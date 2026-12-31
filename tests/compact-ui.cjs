const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

// 仅用于独立数据目录的 Luker；创建 492 套带唯一前缀的主题，最后清理并恢复偏好。
assert(process.env.THEME_MANAGER_TEST_URL, '请设置隔离环境地址 THEME_MANAGER_TEST_URL');
const root = path.resolve(process.env.THEME_MANAGER_SOURCE_ROOT || path.join(__dirname, '..'));
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-manager-v03-'));
const prefix = 'TM-P3-' + Date.now();
const fixtures = Array.from({ length: 492 }, (_, i) => ({
    folder: prefix + '-组' + String(Math.floor(i / 12) + 1).padStart(2, '0'),
    name: prefix + '-' + String(i + 1).padStart(3, '0'),
}));

(async () => {
    const browser = await chromium.launch({ headless: true, ...(process.env.THEME_MANAGER_CHROME ? { executablePath: process.env.THEME_MANAGER_CHROME } : {}) });
    const page = await browser.newPage({ viewport: { width: 375, height: 850 }, isMobile: true, hasTouch: true });
    const errors = [];
    const alerts = [];
    let original;
    page.on('pageerror', error => errors.push(error.stack));
    await page.addLocatorHandler(page.locator('dialog.perf-watchdog-popup[open]'), async popup => {
        alerts.push(await popup.getAttribute('aria-label'));
        console.warn('宿主性能告警：', alerts.at(-1));
        await page.evaluate(() => SillyTavern.getContext().getPerformanceWatchdog()?.muteForSession());
        await popup.locator('.popup-button-ok').click();
    });
    await page.route('**/sillytavern-theme-manager/*', route => {
        const name = new URL(route.request().url()).pathname.split('/').pop();
        return ['script.js', 'style.css'].includes(name) ? route.fulfill({ path: path.join(root, name) }) : route.continue();
    });
    const keys = () => page.locator('.theme-content .theme-item').evaluateAll(rows => rows.map(row => row.dataset.value));
    const rows = count => page.waitForFunction(count => document.querySelectorAll('.theme-content .theme-item').length === count, count);
    const save = () => page.evaluate(async () => { const { saveSettingsDebounced } = await import('/script.js'); saveSettingsDebounced(); await saveSettingsDebounced.flush(); });
    const search = async term => {
        await page.locator('#theme-search-box').fill(term);
        await page.waitForTimeout(250); // 搜索本身有 140ms 防抖。
    };
    const closeSheet = async () => {
        if (await page.locator('#tm-floating-menu').isVisible()) { await page.keyboard.press('Escape'); return; }
        await page.locator('dialog[open]:has(.tm-sheet:not(.tm-popover)) > .popup-button-close:visible').click();
        await page.waitForFunction(() => !document.querySelector('dialog[open]:has(.tm-sheet:not(.tm-popover))'));
    };
    const group = async value => {
        await page.locator('#tm-groups-btn').click();
        await page.locator('[data-group-filter="' + value + '"]').click();
        await page.waitForFunction(() => !document.querySelector('#tm-floating-menu:popover-open'));
    };
    const display = async (selector, value) => {
        await page.locator('#tm-filter-btn').click();
        await page.locator(selector).selectOption(value);
        await page.locator('#tm-filter-btn').click();
        assert(await page.locator('#tm-inline-settings').isHidden());
    };
    const title = key => page.locator('.theme-list .theme-item[data-value="' + key + '"] .theme-item-name');
    const tapTheme = async key => {
        await title(key).scrollIntoViewIfNeeded();
        await page.waitForTimeout(700); // 保留真实触摸滚动保护的冷却时间。
        await title(key).tap();
    };
    const wand = page.locator('#extensionsMenu [data-action-id="theme-manager:open"], #tm-wand-entry');
    const openViaWand = async () => {
        await page.locator('#extensionsMenuButton').click();
        await wand.click();
        await page.locator('dialog.tm-manager-popup[open] #theme-manager-panel').waitFor({ state: 'visible' });
        await page.locator('#theme-search-box').waitFor({ state: 'visible' });
    };
    const ready = async () => {
        await page.waitForSelector('#theme-manager-panel', { state: 'attached', timeout: 60000 });
        await page.addStyleTag({ content: '.lw-onb-backdrop,.uc-onboarding-backdrop{display:none!important}' });
        await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.querySelector('.popup-button-ok')?.click() || dialog.close()));
    };
    try {
        await page.goto(process.env.THEME_MANAGER_TEST_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await ready();
        original = await page.evaluate(() => {
            const ctx = SillyTavern.getContext();
            return { settings: JSON.parse(JSON.stringify(ctx.extensionSettings['theme-manager'])), active: ctx.themes.getActive() };
        });
        console.log('准备 492 套测试主题');
        await page.evaluate(async ({ fixtures, prefix }) => {
            const ctx = SillyTavern.getContext();
            const store = ctx.extensionSettings['theme-manager'];
            const preferences = {
                themeManager_themeFolders: Object.fromEntries(fixtures.map(({ name, folder }) => [name, [folder]])),
                themeManager_viewMode: 'folders', themeManager_listLayout: 'flat', themeManager_groupMode: 'custom',
                themeManager_galleryFilter: '__all__', themeManager_galleryPageSize: 8, themeManager_sort: 'default',
                themeManager_collapsed: true, themeManager_favoritesOnly: false, themeManager_autoCapturePreview: false,
                themeManager_categoryOrder: [...new Set(fixtures.map(theme => theme.folder))], themeManager_collapsedFolders: [],
                themeManager_favorites: fixtures.filter((_, i) => i % 3 === 0).map(theme => theme.name),
                themeManager_usage: Object.fromEntries(fixtures.map(({ name }, i) => [name, { count: i, imported: i + 1 }])),
            };
            for (const { name } of fixtures) {
                if (!await ctx.themes.save(name, { name, blur_tint_color: '#303030', border_color: '#606060', main_text_color: '#eeeeee', custom_css: '' }, { saveSettings: false })) throw new Error('创建测试主题失败 ' + prefix);
            }
            await new Promise(resolve => setTimeout(resolve, 650)); // 先完成主题目录的 300ms 观察器，避免覆盖新测试偏好。
            Object.assign(store, preferences);
            for (const [key, value] of Object.entries(preferences)) localStorage.setItem(key, JSON.stringify(value));
            delete store.themeManager_wandEntry; localStorage.removeItem('themeManager_wandEntry');
        }, { fixtures, prefix });
        await save();
        console.log('测试主题已创建');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await ready();
        assert.equal(await wand.count(), 1, '默认创建一个入口');
        await openViaWand();
        assert(await page.locator('#user-settings-block').evaluate(drawer => drawer.classList.contains('closedDrawer')), '独立窗口不打开用户设置');
        await search(prefix);
        await rows(8);
        assert.equal(await page.locator('.theme-category-title').count(), 0, '平铺不创建分组标题');
        assert.match(await page.locator('.tm-results-summary').innerText(), /492/);
        const libraryRows = await page.locator('.theme-content .theme-item').elementHandles();
        for (const trigger of ['.tm-row-tools-btn', '#tm-groups-btn', '#tm-preview-settings-btn', '#tm-random-scope-btn']) {
            await page.locator(trigger).first().click();
            await page.keyboard.press('Escape');
        }
        assert(await Promise.all(libraryRows.map(row => row.evaluate(element => element.isConnected))).then(values => values.every(Boolean)), '492 套主题下打开和关闭菜单保持当前页节点');
        for (const row of libraryRows) await row.dispose();

        for (const size of [4, 8, 12, 16, 24, 36]) {
            await page.locator('.theme-gallery-page-size').selectOption(String(size));
            await rows(size);
            assert.equal(await page.locator('.theme-gallery-page-info').inputValue(), '1');
            assert.equal(await page.locator('.theme-gallery-page-info option').count(), Math.ceil(492 / size));
        }
        await page.locator('.theme-gallery-page-size').selectOption('8');
        await rows(8);
        await page.locator('.theme-gallery-page-info').selectOption('2');
        await page.waitForFunction(name => !document.querySelector('.theme-content .theme-item[data-value="' + name + '"]'), fixtures[0].name);
        await search(prefix + '-490');
        await rows(1);
        assert.deepEqual(await keys(), [fixtures[489].name], '搜索包含未渲染页面');
        await search(prefix);
        await page.locator('[data-library-scope="favorites"]').click();
        await group(fixtures[0].folder);
        await rows(4);
        assert.deepEqual(await keys(), fixtures.slice(0, 12).filter((_, i) => i % 3 === 0).map(theme => theme.name));
        await search(prefix + '-002');
        await rows(0);
        assert((await page.locator('#tm-groups-btn').innerText()).includes(fixtures[0].folder), '零匹配保留分类');
        await page.locator('#tm-groups-btn').click();
        await page.locator('input[aria-label="搜索分组"]').fill('组01');
        assert.equal(await page.locator('[data-group-filter]').count(), 1);
        assert.match(await page.locator('[data-group-filter]').innerText(), /0 \/ 12/);
        await closeSheet();
        await search(prefix);
        await page.locator('[data-library-scope="all"]').click();
        await group('__all__');
        await display('#tm-list-layout', 'grouped');
        await rows(8);
        assert(await page.locator('.theme-category-title').count() > 0);
        await display('#tm-list-layout', 'flat');
        await display('#tm-sort', 'most');
        await page.waitForFunction(name => document.querySelector('.theme-content .theme-item')?.dataset.value === name, fixtures.at(-1).name);
        await display('#tm-sort', 'default');
        console.log('通过，492 套主题分页、平铺/分组、排序、搜索和收藏组合筛选');

        await page.locator('#batch-edit-btn').click();
        await tapTheme(fixtures[0].name);
        await page.locator('.theme-gallery-page-info').selectOption('2');
        await page.waitForFunction(name => !!document.querySelector('.theme-content .theme-item[data-value="' + name + '"]'), fixtures[8].name);
        await tapTheme(fixtures[8].name);
        await page.locator('#theme-gallery-toggle-btn').click();
        await rows(8);
        await page.locator('.theme-gallery-page-info').selectOption('1');
        await page.waitForFunction(name => document.querySelector('.theme-item[data-value="' + name + '"]')?.classList.contains('selected-for-batch'), fixtures[0].name);
        assert.match(await page.locator('#tm-selection-summary').innerText(), /2.*主题/);
        await page.locator('#batch-edit-btn').click();
        assert.equal(await page.locator('.selected-for-batch').count(), 0);
        await page.locator('#theme-gallery-toggle-btn').click();
        await rows(8);
        await tapTheme(fixtures[0].name);
        await page.waitForFunction(name => SillyTavern.getContext().themes.getActive()?.key === name, fixtures[0].name);
        const usage = () => page.evaluate(key => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_usage[key].count, fixtures[0].name);
        const used = await usage();
        await tapTheme(fixtures[0].name);
        assert.equal(await usage(), used, '重复当前主题不计数');
        let failures = 0;
        await page.route('**/api/themes/get*', route => {
            if (decodeURIComponent(route.request().url()).includes(fixtures[1].name)) { failures++; return route.fulfill({ status: 503, body: 'QA expected failure' }); }
            return route.continue();
        });
        await tapTheme(fixtures[1].name);
        await page.waitForFunction(() => !!document.querySelector('.toast-error'));
        await page.unroute('**/api/themes/get*');
        assert(failures > 0);
        assert.equal(await page.evaluate(() => SillyTavern.getContext().themes.getActive()?.key), fixtures[0].name);
        assert.equal(await page.locator('#themes').inputValue(), fixtures[0].name);
        await page.evaluate(() => toastr.clear()); // 清理测试预期的错误提示，避免遮挡后续顶部按钮。
        await page.evaluate(async name => { const ctx = SillyTavern.getContext(); await ctx.themes.apply(name); }, fixtures.at(-1).name);
        await group(fixtures[0].folder);
        await page.locator('[data-library-scope="favorites"]').click();
        await search('no-such-theme');
        await rows(0);
        await page.locator('#tm-current-locate-btn').click();
        await page.waitForFunction(name => !!document.querySelector('.theme-item.active[data-value="' + name + '"]'), fixtures.at(-1).name);
        assert.equal(await page.locator('#theme-search-box').inputValue(), '');
        console.log('通过，跨页主题选择与画廊高亮、切换计数、503 回退和当前主题定位');

        // 主题菜单取消及内置只读，不应靠隐藏按钮转发操作。
        await search(prefix + '-001');
        await rows(1);
        await page.locator('.tm-row-tools-btn').click();
        assert.equal(await page.locator('.tm-sheet [data-menu-action]').count(), 6);
        await closeSheet();
        assert.equal(await page.locator('#tm-floating-menu:popover-open').count(), 0);
        await search('');
        await page.locator('#tm-current-locate-btn').click();
        await page.evaluate(async () => { const ctx = SillyTavern.getContext(); const builtin = ctx.themes.list().find(theme => theme.builtin); await ctx.themes.apply(builtin.name, { source: builtin.source }); });
        await page.locator('#tm-current-more-btn').click();
        assert.equal(await page.locator('.tm-sheet [data-menu-action="delete"]').count(), 0);
        assert.equal(await page.locator('.tm-sheet [data-menu-action="move"]').count(), 0);
        await closeSheet();

        await page.locator('#tm-preview-settings-btn').click();
        for (const enabled of [false, true, false, true, false]) {
            await page.locator('#tm-wand-entry-toggle').setChecked(enabled);
            assert.equal(await wand.count(), enabled ? 1 : 0, '开关立即增删且不重复');
        }
        await closeSheet();
        await save();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await ready();
        assert.equal(await wand.count(), 0, '刷新保留关闭偏好');
        await page.evaluate(() => {
            if (document.querySelector('#user-settings-block').classList.contains('closedDrawer')) document.querySelector('#user-settings-button .drawer-toggle').click();
        });
        const panelToggle = page.locator('#user-settings-block #tm-panel-toggle');
        await panelToggle.waitFor({ state: 'visible' });
        // 只调整视口不会切换主指针，桌面布局需用鼠标模式验收。
        const cdp = await page.context().newCDPSession(page);
        const setTouch = enabled => cdp.send('Emulation.setTouchEmulationEnabled', { enabled });
        for (const width of [1090, 1280, 375]) {
            await page.setViewportSize({ width, height: 850 });
            await setTouch(width === 375);
            for (const expanded of [true, false]) {
                if (await panelToggle.getAttribute('aria-expanded') !== String(expanded)) await panelToggle.click();
                assert.equal(await page.locator('#theme-manager-content').isVisible(), expanded);
                const layout = await page.locator('.luker-us-theme-selector-row').evaluate(row => {
                    const style = getComputedStyle(row);
                    const panel = row.querySelector('#theme-manager-panel').getBoundingClientRect();
                    const controls = row.querySelector('.luker-us-theme-controls').getBoundingClientRect();
                    return {
                        available: row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
                        width: panel.width, below: controls.top >= panel.bottom - 1,
                        overflow: row.scrollWidth - row.clientWidth,
                    };
                });
                assert(Math.abs(layout.width - layout.available) <= 1 && layout.below && layout.overflow <= 1,
                    '设置页主题美化应独占整行，原生控件在下方 ' + JSON.stringify({ width, expanded, layout }));
                if (!expanded) continue;
                await search(prefix);
                await rows(8);
                const list = await page.locator('#theme-manager-panel').evaluate(panel => {
                    const rect = selector => panel.querySelector(selector).getBoundingClientRect();
                    const row = rect('.theme-list .theme-item');
                    const title = rect('.tm-row-title');
                    const meta = rect('.tm-row-meta');
                    return {
                        height: row.height, offset: row.top - panel.getBoundingClientRect().top,
                        singleLine: title.right < meta.left && Math.abs(title.top - meta.top) < 4,
                        usageVisible: rect('.tm-usage').right <= meta.right + 1,
                    };
                });
                if (width === 375) assert(list.height >= 52 && !list.singleLine, '手机保留双行触控列表');
                else assert(list.height >= 44 && list.height <= 45 && list.offset < 200 && list.singleLine && list.usageVisible,
                    '桌面紧凑列表应保留名称、分组与次数 ' + JSON.stringify(list));
            }
        }
        await page.locator('#tm-preview-settings-btn').click();
        await page.locator('#tm-wand-entry-toggle').check();
        for (const label of ['魔法棒快捷入口', '使用后自动抓拍', '界面防透底', '聊天正文字号与补偿', '预览管理', '数据管理']) assert((await page.locator('.tm-settings-menu').innerText()).includes(label));
        await page.locator('[data-settings-action="data"]').click();
        assert(await page.locator('#user-settings-block').evaluate(drawer => !drawer.classList.contains('closedDrawer')), '从设置菜单进入数据管理保持原抽屉打开');
        const download = page.waitForEvent('download');
        await page.locator('#tm-export-settings-btn').click();
        const backup = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'));
        for (const key of ['themeManager_wandEntry', 'themeManager_listLayout', 'themeManager_favoritesOnly', 'themeManager_themeFolders']) assert(Object.hasOwn(backup, key), '备份包含 ' + key);
        const savedFolders = JSON.parse(backup.themeManager_themeFolders);
        assert.deepEqual(savedFolders[fixtures[0].name], [fixtures[0].folder]);
        savedFolders[fixtures[0].name] = ['导入恢复的分组'];
        backup.themeManager_themeFolders = JSON.stringify(savedFolders);
        backup.themeManager_wandEntry = 'false';
        const chooser = page.waitForEvent('filechooser');
        await page.locator('#tm-import-settings-btn').click();
        page.once('dialog', dialog => dialog.accept());
        await (await chooser).setFiles({ name: 'qa-config.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
        await page.waitForFunction(() => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_wandEntry === false);
        assert.equal(await wand.count(), 0, '导入配置即时恢复开关');
        assert.deepEqual(await page.evaluate(name => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_themeFolders[name], fixtures[0].name), ['导入恢复的分组']);
        await page.locator('#toast-container .toast-success').filter({ hasText: '导入成功' }).waitFor({ state: 'visible' });
        await page.evaluate(() => toastr.clear()); // 关闭导入成功提示，宿主收纳后的提示仍可能遮挡窗口顶部。
        await page.waitForFunction(() => !document.querySelector('#toast-container .toast'));
        await closeSheet();
        await page.locator('#tm-preview-settings-btn').click();
        await page.locator('#tm-wand-entry-toggle').check();
        await closeSheet();
        await page.locator('#us_tab_chat').click();
        await page.locator('#settingsSearch').fill('no-such-setting-qa');
        await page.locator('#user-settings-button .drawer-toggle').click();
        await openViaWand();
        assert.equal(await page.locator('#us_tab_chat').getAttribute('aria-selected'), 'true', '独立窗口保持设置分类');
        assert.equal(await page.locator('#settingsSearch').inputValue(), 'no-such-setting-qa');
        assert(await page.locator('#user-settings-block').evaluate(drawer => drawer.classList.contains('closedDrawer')));
        assert.equal(await page.locator('#theme-manager-panel').count(), 1, '面板只有一份状态');
        await page.locator('#tm-preview-settings-btn').click();
        await closeSheet();
        assert.equal(await page.locator('dialog.tm-manager-popup[open]').count(), 1, '关闭子设置保留管理窗口');
        await page.locator('dialog.tm-manager-popup > .popup-button-close').click();
        await page.waitForFunction(() => !!document.querySelector('#user-settings-block #theme-manager-panel'));
        await openViaWand();
        console.log('通过，菜单取消、内置只读、魔法棒反复开关与刷新、备份导入及独立窗口生命周期');

        await search(prefix);
        await page.locator('#theme-gallery-toggle-btn').click();
        await rows(8);
        await page.setViewportSize({ width: 1280, height: 900 });
        await setTouch(false);
        await page.locator('#batch-edit-btn').click();
        const panel = page.locator('#theme-manager-panel');
        for (const [width, columns] of [[420, 2], [460, 3], [556, 3], [680, 4]]) {
            const layout = await panel.evaluate((panel, width) => {
                panel.style.width = width + 'px';
                const rect = selector => panel.querySelector(selector).getBoundingClientRect();
                const mid = selector => rect(selector).top + rect(selector).height / 2;
                return {
                    columns: getComputedStyle(panel.querySelector('.theme-gallery-grid')).gridTemplateColumns.split(' ').length,
                    paired: Math.abs(mid('.tm-current-theme-bar') - mid('.tm-quick-tools')) < 1 &&
                        Math.abs(mid('.tm-search-row') - mid('.tm-library-filters')) < 1,
                    fullWidth: ['#batch-actions-bar', '.theme-content'].every(s => Math.abs(rect(s).width - width) < 1),
                    overflow: panel.scrollWidth - panel.clientWidth,
                };
            }, width);
            assert.deepEqual(layout, { columns, paired: columns > 2, fullWidth: true, overflow: 0 }, '独立窗口实际面板宽度 ' + width);
        }
        await panel.evaluate(panel => panel.style.removeProperty('width'));
        await page.locator('#batch-edit-btn').click();
        await setTouch(true);
        assert(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), '切回触屏模式');
        const layouts = [];
        for (const [width, height] of [[320, 656], [375, 850], [390, 844], [412, 915], [844, 390], [1280, 900]]) {
            await page.setViewportSize({ width, height });
            await panel.evaluate(panel => panel.scrollIntoView({ block: 'start' }));
            const layout = await panel.evaluate(panel => {
                const content = panel.querySelector('.theme-content');
                const pager = panel.querySelector('.theme-gallery-pager').getBoundingClientRect();
                const columns = getComputedStyle(panel.querySelector('.theme-gallery-grid')).gridTemplateColumns.split(' ').length;
                const stacked = panel.querySelector('.tm-quick-tools').getBoundingClientRect().top >= panel.querySelector('.tm-current-theme-bar').getBoundingClientRect().bottom;
                return { width: innerWidth, client: panel.clientWidth, scroll: panel.scrollWidth, columns, stacked, overflow: getComputedStyle(content).overflowY, maxHeight: getComputedStyle(content).maxHeight, pagerBottom: pager.bottom };
            });
            assert(layout.scroll <= layout.client + 1, '面板不能横向溢出 ' + width);
            assert(layout.columns === 2 && layout.stacked, '触屏横竖屏均保留双列与分行按钮 ' + width);
            assert.equal(layout.overflow, 'visible');
            assert.equal(layout.maxHeight, 'none');
            assert(layout.pagerBottom <= height + 1, '独立窗口分页不能超出视口');
            if (width === 320) {
                const pagerOnTop = await panel.evaluate(panel => {
                    const pager = panel.querySelector('.theme-gallery-pager');
                    const action = panel.querySelector('.theme-gallery-card:nth-child(5) .theme-gallery-quick-actions button');
                    const mid = el => el.getBoundingClientRect().top + el.offsetHeight / 2;
                    panel.closest('.popup-content').scrollTop += mid(action) - mid(pager);
                    const x = action.getBoundingClientRect().left + action.offsetWidth / 2;
                    return pager.contains(document.elementFromPoint(x, mid(action)));
                });
                assert(pagerOnTop, '画廊快捷按钮滚至吸底分页下方时不能拦截点击');
            }
            layouts.push(layout);
            await page.screenshot({ path: path.join(output, 'compact-' + width + '.png') });
        }
        console.log('布局测量', JSON.stringify(layouts));
        await page.setViewportSize({ width: 375, height: 900 });
        const override = await page.addStyleTag({ content: 'button{font-size:28px!important;padding:24px!important;min-width:160px!important;height:90px!important;box-shadow:0 0 10px red!important}button::before{content:"装饰"!important} :root{--SmartThemeBlurTintColor:#f2f2f2;--SmartThemeBodyColor:#202020;--mainFontSize:22px}' });
        const themed = await page.locator('#theme-manager-panel').evaluate(panel => ({ client: panel.clientWidth, scroll: panel.scrollWidth, height: panel.querySelector('#tm-panel-toggle').getBoundingClientRect().height, font: getComputedStyle(panel.querySelector('#batch-edit-btn')).fontSize }));
        assert(themed.scroll <= themed.client + 1, '强势全局 button CSS 下不能溢出');
        assert(themed.height <= 44, '图标按钮维持点击区域尺寸');
        assert(parseFloat(themed.font) <= 16, '按钮字体不被全局 CSS 放大');
        await page.screenshot({ path: path.join(output, 'compact-global-css.png') });
        await override.evaluate(element => element.remove());
        await cdp.detach();
        assert.deepEqual(errors, [], '无浏览器 pageerror');
        console.log('通过，桌面自适应布局、手机横竖屏滚动、吸底分页及全局主题 CSS；截图：' + output);
        console.log('宿主性能告警次数：' + alerts.length);
    } catch (error) {
        console.error(error);
        console.error('失败现场', await page.locator('#theme-manager-panel').innerText().catch(() => ''), errors);
        await page.screenshot({ path: path.join(output, 'failure.png') });
        console.error('截图目录：' + output);
        throw error;
    } finally {
        try {
            if (original) await page.evaluate(async ({ prefix, original }) => {
                const ctx = SillyTavern.getContext();
                for (const theme of ctx.themes.list().filter(theme => !theme.builtin && theme.name.includes(prefix))) await ctx.themes.delete(theme.name);
                if (original.active) await ctx.themes.apply(original.active.name, { source: original.active.source });
                const store = ctx.extensionSettings['theme-manager'];
                for (const key of Object.keys(store)) { localStorage.removeItem(key); delete store[key]; }
                Object.assign(store, original.settings);
                for (const [key, value] of Object.entries(store)) localStorage.setItem(key, JSON.stringify(value));
                const { saveSettingsDebounced } = await import('/script.js'); saveSettingsDebounced(); await saveSettingsDebounced.flush();
            }, { prefix, original });
        } finally { await browser.close(); }
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
