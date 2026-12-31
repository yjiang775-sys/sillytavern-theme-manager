const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

assert(process.env.THEME_MANAGER_TEST_URL, '请设置隔离环境地址 THEME_MANAGER_TEST_URL');
const root = path.resolve(process.env.THEME_MANAGER_SOURCE_ROOT || path.join(__dirname, '..'));
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-manager-popups-'));
const prefix = 'TM-P5-' + Date.now();
const names = [prefix + '-截图红页面蓝', prefix + '-慢迁移'];
const oldName = '[' + prefix + ']' + names[1];

(async () => {
    const browser = await chromium.launch({ headless: true, ...(process.env.THEME_MANAGER_CHROME ? { executablePath: process.env.THEME_MANAGER_CHROME } : {}) });
    const page = await browser.newPage({ viewport: { width: 375, height: 850 }, isMobile: true, hasTouch: true });
    const errors = [], reads = [];
    let original, releaseRename, reachedRename;
    const renameGate = new Promise(resolve => { releaseRename = resolve; });
    const renameReached = new Promise(resolve => { reachedRename = resolve; });
    page.on('pageerror', error => errors.push(error.stack));
    await page.addLocatorHandler(page.locator('#toast-container .toast').first(), async () => {
        await page.evaluate(() => toastr.remove());
    });
    page.on('request', request => {
        if (request.url().includes('/api/themes/get?')) reads.push(new URL(request.url()).searchParams.get('name'));
    });
    await page.route('**/sillytavern-theme-manager/*', route => {
        const name = new URL(route.request().url()).pathname.split('/').pop();
        return ['script.js', 'style.css'].includes(name) ? route.fulfill({ path: path.join(root, name) }) : route.continue();
    });
    await page.addLocatorHandler(page.locator('dialog.perf-watchdog-popup[open]'), async popup => {
        console.warn('宿主性能告警：', await popup.getAttribute('aria-label'));
        await page.evaluate(() => SillyTavern.getContext().getPerformanceWatchdog()?.muteForSession());
        await popup.locator('.popup-button-ok').click();
    });
    const ready = async () => {
        await page.waitForSelector('#theme-manager-panel', { state: 'attached', timeout: 60000 });
        await page.addStyleTag({ content: '.lw-onb-backdrop,.uc-onboarding-backdrop{display:none!important}' });
        await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.querySelector('.popup-button-ok')?.click() || dialog.close()));
    };
    const close = async selector => {
        if (await page.locator('#tm-floating-menu ' + selector).count()) { await page.keyboard.press('Escape'); return; }
        await page.locator('dialog[open]:has(' + selector + ') > .popup-button-close').click();
        await page.waitForFunction(selector => !document.querySelector('dialog[open]:has(' + selector + ')'), selector);
    };
    const popupStyle = async selector => {
        if (await page.locator('#tm-floating-menu ' + selector).count()) {
            const style = await page.locator('#tm-floating-menu').evaluate(menu => ({
                open: menu.matches(':popover-open'), animation: getComputedStyle(menu).animationName,
                blur: getComputedStyle(menu).backdropFilter,
                backdrop: getComputedStyle(menu, '::backdrop').backgroundColor,
            }));
            assert(style.open); assert.equal(style.animation, 'none'); assert.equal(style.blur, 'none');
            assert.equal(style.backdrop, 'rgba(0, 0, 0, 0)'); return;
        }
        const style = await page.locator('dialog[open]:has(' + selector + ')').evaluate(dialog => ({
            marked: dialog.classList.contains('tm-popup'), animation: getComputedStyle(dialog).animationName,
            backdrop: getComputedStyle(dialog, '::backdrop').backdropFilter,
        }));
        assert(style.marked); assert.equal(style.animation, 'none'); assert.equal(style.backdrop, 'none');
    };
    try {
        await page.goto(process.env.THEME_MANAGER_TEST_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }); await ready();
        original = await page.evaluate(() => {
            const ctx = SillyTavern.getContext();
            return { settings: JSON.parse(JSON.stringify(ctx.extensionSettings['theme-manager'])), active: ctx.themes.getActive() };
        });
        await page.evaluate(async ({ names, oldName, original }) => {
            const ctx = SillyTavern.getContext();
            for (const name of [names[0], oldName]) {
                const tint = name === names[0] ? '#0000ff' : '#c80000';
                if (!await ctx.themes.save(name, { name, main_text_color: '#eeeeee', blur_tint_color: tint, border_color: tint, custom_css: '' }, { saveSettings: false })) throw new Error('创建测试主题失败');
            }
            await ctx.themes.apply(original.active.name, { source: original.active.source });
            await new Promise(resolve => setTimeout(resolve, 650));
            const prefs = {
                themeManager_collapsed: true, themeManager_wandEntry: true, themeManager_viewMode: 'gallery',
                themeManager_groupMode: 'custom', themeManager_galleryFilter: '__all__', themeManager_galleryColorFilter: '__all__',
                themeManager_colorGranularity: 12,
                themeManager_galleryPageSize: 36, themeManager_favoritesOnly: false, themeManager_autoCapturePreview: false,
                themeManager_themeFolders: {}, themeManager_sort: 'default',
            };
            Object.assign(ctx.extensionSettings['theme-manager'], prefs);
            for (const [key, value] of Object.entries(prefs)) localStorage.setItem(key, JSON.stringify(value));
            const summaries = JSON.parse(localStorage.getItem('themeManager_paletteSummariesV2') || '{}');
            summaries[names[0]] = { blur_tint_color: '#0000ff', border_color: '#0000ff' };
            localStorage.setItem('themeManager_paletteSummariesV2', JSON.stringify(summaries));
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 24;
            const paint = canvas.getContext('2d'); paint.fillStyle = '#c80000'; paint.fillRect(0, 0, 24, 24);
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
            await new Promise((resolve, reject) => {
                const request = indexedDB.open('ThemeManagerPreviewImages', 1);
                request.onupgradeneeded = () => request.result.createObjectStore('previewImages');
                request.onsuccess = () => {
                    const tx = request.result.transaction('previewImages', 'readwrite'); tx.objectStore('previewImages').put(blob, names[0]);
                    tx.oncomplete = () => { request.result.close(); resolve(); }; tx.onerror = () => reject(tx.error);
                };
                request.onerror = () => reject(request.error);
            });
            ctx.saveSettingsDebounced(); await ctx.saveSettingsDebounced.flush();
        }, { names, oldName, original });
        await page.route('**/api/themes/rename', async route => {
            if (route.request().postData()?.includes(prefix)) { reachedRename(); await renameGate; }
            return route.continue();
        });
        await page.reload({ waitUntil: 'domcontentloaded' }); await ready();
        await page.addStyleTag({ content: ':root{--SmartThemeBackdropFilter2x:blur(80px)!important}.popup{--popup-animation-speed:3s!important}' });
        await page.locator('#extensionsMenuButton').click();
        await page.evaluate(() => {
            window.__tmPopupStart = performance.now();
            document.querySelector('[data-action-id="theme-manager:open"],#tm-wand-entry').click();
        });
        await page.waitForSelector('dialog.tm-manager-popup[open] #theme-manager-panel', { state: 'visible', timeout: 2500 });
        const openMs = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(Math.round(performance.now() - window.__tmPopupStart)))));
        await renameReached; await popupStyle('#theme-manager-panel');
        releaseRename();
        await page.waitForSelector('.theme-gallery-card[data-value="' + names[1] + '"]', { timeout: 30000 });
        console.log('通过：迁移请求仍被阻塞时窗口已显示；浏览器观测打开耗时 ' + openMs + 'ms');
        await page.locator('#theme-search-box').fill(prefix);
        await page.waitForFunction(() => document.querySelectorAll('.theme-gallery-card').length === 2);
        const readStart = reads.length;
        await page.locator('#tm-groups-btn').click(); await popupStyle('.tm-library-sheet');
        await page.locator('.tm-library-sheet [data-group-mode="color"]').click();
        await page.waitForFunction(name => JSON.parse(localStorage.getItem('themeManager_themeColorsV1') || '{}')[name]?.c12 === '红色', names[0]);
        assert(!reads.slice(readStart).includes(names[0]), '识别有截图的主题不额外读取完整主题 JSON');
        await close('.tm-library-sheet');
        await page.locator('#tm-filter-btn').click();
        assert(await page.locator('#tm-inline-settings').isVisible());
        await page.locator('#tm-filter-btn').click();
        await page.locator('.theme-gallery-card[data-value="' + names[0] + '"] .tm-row-tools-btn').click();
        await popupStyle('.tm-action-sheet'); await close('.tm-action-sheet');
        await page.locator('#tm-preview-settings-btn').click(); await popupStyle('.tm-settings-menu'); await close('.tm-settings-menu');
        console.log('通过：截图覆盖页面配色，管理窗口静态遮罩，分组/主题/设置为无模糊锚点菜单，排序原位展开');
        await page.waitForFunction(() => document.querySelector('#tm-color-scan-status').hidden);
        await page.waitForTimeout(300);
        await page.evaluate(() => {
            window.__tmOriginalCards = [...document.querySelectorAll('.theme-content .theme-item')];
            window.__tmMenuMutations = 0;
            window.__tmMenuObserver = new MutationObserver(records => { window.__tmMenuMutations += records.filter(record => record.type === 'childList').length; });
            window.__tmMenuObserver.observe(document.querySelector('.theme-content'), { childList: true, subtree: true });
        });
        const times = [];
        for (let cycle = 0; cycle < 3; cycle++) {
            for (const trigger of ['.tm-row-tools-btn', '#tm-groups-btn', '#tm-preview-settings-btn', '#tm-random-scope-btn']) {
                const button = page.locator(trigger).first();
                await button.evaluate(button => { window.__tmMenuStart = performance.now(); button.click(); });
                await page.locator('#tm-floating-menu').waitFor({ state: 'visible' });
                times.push(await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(Math.round(performance.now() - window.__tmMenuStart))))));
                assert.equal(await page.locator('#tm-floating-menu').count(), 1, '所有菜单共用一个 DOM');
                await page.keyboard.press('Escape');
                assert(await button.evaluate(button => document.activeElement === button), 'Esc 恢复触发按钮焦点');
                assert.equal(await button.getAttribute('aria-expanded'), 'false');
            }
            await page.locator('#tm-filter-btn').click();
            assert(await page.locator('#tm-inline-settings').isVisible());
            await page.locator('#tm-filter-btn').click();
        }
        assert.deepEqual(await page.evaluate(() => {
            window.__tmMenuObserver.disconnect();
            return { mutations: window.__tmMenuMutations, same: window.__tmOriginalCards.every(card => card.isConnected) };
        }), { mutations: 0, same: true }, '菜单和原位排序开关不重建主题卡片');
        console.log('通过：12 次菜单开关共用 DOM、Esc 焦点还原、卡片节点零重建；本机点击至观测帧 ' + JSON.stringify(times) + 'ms');
        await page.locator('#tm-random-scope-btn').click();
        const scope = await page.locator('[data-menu-action="1"]').innerText();
        const previousFilter = await page.locator('#tm-groups-btn').innerText();
        await page.locator('[data-menu-action="1"]').click();
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('themeManager_randomCategory'))), scope.trim(), '随机范围选择持久化');
        assert.equal(await page.locator('#tm-groups-btn').innerText(), previousFilter, '随机范围不改变主题库筛选');
        await page.locator('#tm-random-scope-btn').click();
        assert.equal(await page.locator('[data-menu-action="1"]').getAttribute('aria-pressed'), 'true');
        await page.locator('[data-menu-action="0"]').click();
        await page.locator('#tm-preview-settings-btn').click();
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'tm-wand-entry-toggle', '键盘可进入菜单开关');
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'tm-auto-capture-checkbox');
        await page.keyboard.press('Escape');
        await page.locator('.tm-row-tools-btn').first().click();
        assert.match(await page.locator('.tm-menu-summary').innerText(), /使用 \d+ 次/);
        assert.equal(await page.locator('.tm-action-sheet [data-menu-action="favorite"]').count(), 0, '画廊已有收藏按钮');
        await page.keyboard.press('Escape');
        await page.locator('#tm-preview-settings-btn').click();
        await page.evaluate(() => {
            window.__tmOutsideClicks = 0;
            document.querySelector('.theme-gallery-card').addEventListener('click', () => window.__tmOutsideClicks++);
        });
        const card = await page.locator('.theme-gallery-card').first().boundingBox();
        // 设置菜单位于顶部，卡片底部在菜单外。
        const menuBounds = await page.locator('#tm-floating-menu').boundingBox();
        const outside = { x: card.x + card.width / 2, y: card.y + card.height - 10 };
        if (outside.y <= menuBounds.y + menuBounds.height) outside.y = menuBounds.y + menuBounds.height + 8;
        await page.mouse.click(outside.x, outside.y);
        assert(await page.locator('#tm-floating-menu').isHidden(), '点外部关闭');
        assert.equal(await page.evaluate(() => window.__tmOutsideClicks), 0, '关闭菜单的点击不穿透至卡片');
        for (const [width, height] of [[320, 656], [390, 844], [568, 320], [844, 390], [1280, 900]]) {
            await page.setViewportSize({ width, height });
            assert(await page.locator('.theme-gallery-pager select').evaluateAll(selects => selects.every(select => parseFloat(getComputedStyle(select).fontSize) >= 16)),
                '触屏分页输入保持 16px 字号，避免 iOS 聚焦缩放');
            for (const trigger of ['#tm-preview-settings-btn', '#tm-groups-btn', '#tm-random-scope-btn', '.tm-row-tools-btn']) {
                await page.locator(trigger).first().click();
                const bounds = await page.locator('#tm-floating-menu').boundingBox();
                assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1,
                    '横竖屏菜单在视口内 ' + JSON.stringify({ width, height, trigger, bounds }));
                const menuLayout = await page.locator('#tm-floating-menu').evaluate(menu => {
                    const style = getComputedStyle(menu);
                    return { scroll: menu.scrollHeight, client: menu.clientHeight, border: parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth) };
                });
                if (menuLayout.scroll + menuLayout.border <= height - 16) {
                    assert(menuLayout.scroll <= menuLayout.client + 1, '完整菜单可放入视口时不裁短 ' + JSON.stringify({ width, trigger, menuLayout }));
                }
                const lastAction = page.locator('#tm-floating-menu button:visible').last();
                await lastAction.scrollIntoViewIfNeeded();
                const actionBounds = await lastAction.boundingBox();
                assert(actionBounds.y >= bounds.y && actionBounds.y + actionBounds.height <= bounds.y + bounds.height + 1,
                    '菜单底项可完整滚动触达 ' + JSON.stringify({ width, trigger, bounds, actionBounds }));
                await page.screenshot({ path: path.join(output, 'menu-' + width + '-' + trigger.replace(/[^a-z-]/g, '') + '.png') });
                await page.keyboard.press('Escape');
            }
            await page.locator('.tm-row-tools-btn').first().click();
            await page.locator('[data-menu-action="preview"]').click();
            const preview = page.locator('dialog[open]:has(.tm-preview-dialog)');
            await preview.locator('.tm-preview-stage').waitFor({ state: 'visible' });
            const previewBounds = await preview.boundingBox();
            assert(previewBounds.x >= 0 && previewBounds.y >= 0 && previewBounds.x + previewBounds.width <= width + 1 && previewBounds.y + previewBounds.height <= height - 8,
                '预览弹窗完整位于视口内 ' + JSON.stringify({ width, height, previewBounds }));
            for (const button of await preview.locator('.tm-preview-btn-row button:visible').all()) {
                await button.scrollIntoViewIfNeeded();
                const buttonBounds = await button.boundingBox();
                const contentBounds = await preview.locator('.popup-content').boundingBox();
                assert(buttonBounds.y >= contentBounds.y && buttonBounds.y + buttonBounds.height <= contentBounds.y + contentBounds.height + 1,
                    '预览操作可完整滚动触达 ' + JSON.stringify({ width, buttonBounds, contentBounds }));
            }
            const closeBounds = await preview.locator('> .popup-button-close').boundingBox();
            assert(closeBounds.y >= 0 && closeBounds.y + closeBounds.height <= height, '预览关闭按钮位于视口内');
            await page.screenshot({ path: path.join(output, 'preview-' + width + '.png') });
            await close('.tm-preview-dialog');
        }
        await page.evaluate(async name => { await SillyTavern.getContext().themes.apply(name); }, names[0]);
        await page.waitForFunction(() => getComputedStyle(document.querySelector('#theme-manager-panel')).color === 'rgb(238, 238, 238)');
        const light = await page.addStyleTag({ content: ':root{}' });
        for (const mode of ['dark', 'light']) {
            await light.evaluate((element, mode) => { element.textContent = mode === 'light'
                ? ':root{--SmartThemeBodyColor:#202020!important;--SmartThemeBlurTintColor:#f3f3f3!important;--SmartThemeBorderColor:#aaa!important;--SmartThemeQuoteColor:#37675b!important;--tm-solid-panel-bg:#f3f3f3!important}'
                : ':root{--SmartThemeBodyColor:#eeeeee!important;--SmartThemeBlurTintColor:#303030!important;--SmartThemeBorderColor:#777!important;--SmartThemeQuoteColor:#a7d2c5!important;--tm-solid-panel-bg:#26282e!important}'; }, mode);
            for (const width of [320, 375, 412, 1100]) {
                await page.setViewportSize({ width, height: 850 });
                const layout = await page.locator('#theme-manager-panel').evaluate(panel => {
                    const card = panel.querySelector('.theme-gallery-card');
                    return { client: panel.clientWidth, scroll: panel.scrollWidth,
                        text: getComputedStyle(panel).color,
                        buttons: [...card.querySelectorAll('.theme-gallery-quick-actions button,.tm-row-tools-btn')].map(button => { const rect = button.getBoundingClientRect(); return [rect.width, rect.height, getComputedStyle(button).filter]; }) };
                });
                assert(layout.scroll <= layout.client + 1, '不横向溢出');
                assert(layout.buttons.every(([w, h]) => w === 30 && h === 30), mode + ' ' + width + 'px 卡片按钮为 30px');
                assert.equal(layout.text, mode === 'light' ? 'rgb(32, 32, 32)' : 'rgb(238, 238, 238)');
                assert(layout.buttons.every(([, , filter]) => filter === 'none'), '卡片小按钮无发光滤镜');
                await page.screenshot({ path: path.join(output, mode + '-' + width + '.png') });
            }
        }
        await page.locator('#tm-groups-btn').click();
        await page.locator('#tm-recalc-colors-btn').click();
        await page.waitForFunction(() => document.querySelector('#tm-color-scan-status').hidden);
        await page.locator('[data-group-filter="红色"]').click();
        await page.waitForFunction(() => document.querySelectorAll('.theme-gallery-card').length === 2);
        await page.locator('.theme-gallery-card[data-value="' + names[0] + '"] .preview-btn').click();
        await page.locator('.tm-preview-dialog').waitFor({ state: 'visible' });
        const bluePng = await page.evaluate(() => {
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 24;
            const paint = canvas.getContext('2d'); paint.fillStyle = '#0000ff'; paint.fillRect(0, 0, 24, 24);
            return canvas.toDataURL('image/png').split(',')[1];
        });
        const chooser = page.waitForEvent('filechooser');
        await page.locator('.tm-preview-dialog').getByRole('button', { name: /上传本地图/ }).click();
        await (await chooser).setFiles({ name: 'blue-preview.png', mimeType: 'image/png', buffer: Buffer.from(bluePng, 'base64') });
        await page.waitForFunction(name => JSON.parse(localStorage.getItem('themeManager_themeColorsV1') || '{}')[name]?.c12 === '蓝色', names[0]);
        await close('.tm-preview-dialog');
        await page.waitForFunction(name => { const cards = document.querySelectorAll('.theme-gallery-card'); return cards.length === 1 && cards[0].dataset.value === name; }, names[1]);
        console.log('通过：红色截图替换为蓝色后，当前红色筛选立即更新');
        await light.evaluate(element => element.remove());
        await page.evaluate(async active => { await SillyTavern.getContext().themes.apply(active.name, { source: active.source }); }, original.active);
        await page.evaluate(async name => {
            const ctx = SillyTavern.getContext();
            if (!await ctx.themes.save(name, { name, main_text_color: '#eeeeee', blur_tint_color: '#c80000', border_color: '#c80000', custom_css: '' }, { saveSettings: false })) throw new Error('修改测试主题配色失败');
            await new Promise((resolve, reject) => {
                const request = indexedDB.open('ThemeManagerPreviewImages', 1);
                request.onsuccess = () => {
                    const tx = request.result.transaction('previewImages', 'readwrite');
                    tx.objectStore('previewImages').put(new Blob(['broken-preview'], { type: 'image/png' }), name);
                    tx.oncomplete = () => { request.result.close(); resolve(); };
                    tx.onerror = () => reject(tx.error);
                };
                request.onerror = () => reject(request.error);
            });
        }, names[0]);
        const fallbackReadStart = reads.length;
        await page.locator('#tm-groups-btn').click();
        await page.locator('#tm-recalc-colors-btn').click();
        await page.waitForFunction(name => {
            const cached = JSON.parse(localStorage.getItem('themeManager_themeColorsV1') || '{}')[name];
            return cached?.c12 === '红色' && cached.fromPreview === false;
        }, names[0]);
        assert(reads.slice(fallbackReadStart).includes(names[0]), '损坏截图强制重算时读取最新主题');
        await close('.tm-library-sheet');
        await page.waitForFunction(() => document.querySelectorAll('.theme-gallery-card').length === 2);
        console.log('通过：截图损坏后强制识色读取最新页面配色，主题重新进入红色筛选');
        await page.locator('dialog.tm-manager-popup > .popup-button-close').click();
        await page.waitForFunction(() => !!document.querySelector('#user-settings-block #theme-manager-panel'));
        assert(await page.locator('#theme-manager-content').evaluate(element => element.hidden));
        assert.equal(errors.length, 0, errors.join('\n'));
        console.log('通过：深浅色主题、四种宽度、30px 卡片按钮、关闭还原；截图：' + output);
    } catch (error) {
        console.error('失败时识色状态：', await page.evaluate(names => names.map(name => ({
            name, color: JSON.parse(localStorage.getItem('themeManager_themeColorsV1') || '{}')[name],
            palette: JSON.parse(localStorage.getItem('themeManager_paletteSummariesV2') || '{}')[name],
        })), names).catch(() => null));
        console.error('测试主题读取：', reads.filter(name => names.includes(name)));
        console.error('页面异常：', errors);
        await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
        console.error('截图目录：' + output); throw error;
    } finally {
        releaseRename();
        if (original) await page.evaluate(async ({ names, oldName, original }) => {
            const ctx = SillyTavern.getContext();
            document.querySelectorAll('dialog[open]').forEach(dialog => dialog.querySelector('.popup-button-ok')?.click() || dialog.close());
            await ctx.themes.apply(original.active.name, { source: original.active.source });
            for (const name of [...names, oldName]) if (ctx.themes.list().some(entry => entry.key === name)) await ctx.themes.delete(name);
            ctx.extensionSettings['theme-manager'] = original.settings;
            for (const key of Object.keys(localStorage)) if (key.startsWith('themeManager_')) localStorage.removeItem(key);
            for (const [key, value] of Object.entries(original.settings)) localStorage.setItem(key, JSON.stringify(value));
            const request = indexedDB.open('ThemeManagerPreviewImages', 1);
            request.onsuccess = () => { const tx = request.result.transaction('previewImages', 'readwrite'); for (const name of [...names, oldName]) tx.objectStore('previewImages').delete(name); tx.oncomplete = () => request.result.close(); };
            ctx.saveSettingsDebounced(); await ctx.saveSettingsDebounced.flush();
        }, { names, oldName, original }).catch(error => console.error('清理失败', error));
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
