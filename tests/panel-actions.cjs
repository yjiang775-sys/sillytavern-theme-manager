const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
assert(process.env.THEME_MANAGER_TEST_URL, '请设置隔离环境地址 THEME_MANAGER_TEST_URL');
const root = path.resolve(process.env.THEME_MANAGER_SOURCE_ROOT || path.join(__dirname, '..'));
const prefix = 'TM-A3-' + Date.now();
const folders = [prefix + '-甲组', prefix + '-乙组'];
const names = [prefix + '-长名称主题一', prefix + '-长名称主题二'];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=', 'base64');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-manager-actions-'));

(async () => {
    const browser = await chromium.launch({ headless: true, ...(process.env.THEME_MANAGER_CHROME ? { executablePath: process.env.THEME_MANAGER_CHROME } : {}) });
    const page = await browser.newPage({ viewport: { width: 375, height: 850 }, isMobile: true, hasTouch: true });
    const errors = [];
    const themeWrites = [];
    let original;
    page.on('pageerror', error => errors.push(error.stack));
    await page.addLocatorHandler(page.locator('#toast-container .toast').first(), async () => {
        await page.evaluate(() => toastr.remove());
    });
    page.on('request', request => { if (/\/api\/themes\/(save|rename|delete)(?:$|[?-])/.test(request.url())) themeWrites.push(request.url()); });
    await page.route('**/sillytavern-theme-manager/*', route => {
        const file = new URL(route.request().url()).pathname.split('/').pop();
        return ['script.js', 'style.css'].includes(file) ? route.fulfill({ path: path.join(root, file) }) : route.continue();
    });
    await page.addLocatorHandler(page.locator('dialog.perf-watchdog-popup[open]'), async popup => {
        console.warn('宿主性能告警：', await popup.getAttribute('aria-label'));
        await page.evaluate(() => SillyTavern.getContext().getPerformanceWatchdog()?.muteForSession());
        await popup.locator('.popup-button-ok').click();
    });
    const save = () => page.evaluate(async () => { const { saveSettingsDebounced } = await import('/script.js'); saveSettingsDebounced(); await saveSettingsDebounced.flush(); });
    const ready = async () => {
        await page.waitForSelector('#theme-manager-panel', { state: 'attached', timeout: 60000 });
        await page.addStyleTag({ content: '.lw-onb-backdrop,.uc-onboarding-backdrop{display:none!important}' });
        await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.querySelector('.popup-button-ok')?.click() || dialog.close()));
    };
    const open = async () => {
        await page.locator('#extensionsMenuButton').click();
        await page.locator('[data-action-id="theme-manager:open"]').click();
        await page.locator('dialog.tm-manager-popup[open]').waitFor({ state: 'visible' });
    };
    const close = async selector => {
        if (await page.locator('#tm-floating-menu ' + selector).count()) { await page.keyboard.press('Escape'); return; }
        await page.locator('dialog[open]:has(' + selector + ') > .popup-button-close').click();
        await page.waitForFunction(selector => !document.querySelector('dialog[open]:has(' + selector + ')'), selector);
    };
    const search = async () => {
        await page.locator('#theme-search-box').fill(prefix);
        await page.waitForFunction(() => document.querySelectorAll('.theme-content .theme-item').length === 2);
    };
    const menu = async (name, action) => {
        await page.locator('.theme-item[data-value="' + name + '"] .tm-row-tools-btn').click();
        await page.locator('.tm-action-sheet [data-menu-action="' + action + '"]').click();
    };
    const exists = name => page.waitForFunction(name => SillyTavern.getContext().themes.list().some(theme => theme.key === name), name);
    try {
        await page.goto(process.env.THEME_MANAGER_TEST_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await ready();
        original = await page.evaluate(() => { const ctx = SillyTavern.getContext(); return { settings: JSON.parse(JSON.stringify(ctx.extensionSettings['theme-manager'])), active: ctx.themes.getActive() }; });
        await page.locator('#backgrounds-drawer-toggle').click();
        await page.waitForSelector('#bg_menu_content .bg_example[bgfile]', { state: 'attached' });
        await page.locator('#backgrounds-drawer-toggle').click();
        await page.evaluate(async ({ names, folders, original, png }) => {
            const ctx = SillyTavern.getContext();
            for (const [index, name] of names.entries()) await ctx.themes.save(name, { name, blur_tint_color: index ? '#f3f3f3' : '#303030', main_text_color: index ? '#202020' : '#eeeeee', border_color: index ? '#cccccc' : '#555555', quote_text_color: index ? '#985838' : '#ddaa66', custom_css: '' }, { saveSettings: false });
            await ctx.themes.apply(original.active.name, { source: original.active.source });
            await new Promise(resolve => setTimeout(resolve, 650)); // 等主题目录的 300ms 观察器完成，再写入测试偏好。
            const prefs = {
                themeManager_themeFolders: Object.fromEntries(names.map((name, i) => [name, [folders[i]]])),
                themeManager_collapsed: true, themeManager_wandEntry: true, themeManager_viewMode: 'folders', themeManager_listLayout: 'flat',
                themeManager_groupMode: 'custom', themeManager_galleryFilter: '__all__', themeManager_galleryColorFilter: '__favorites__',
                themeManager_favoritesOnly: false, themeManager_galleryPageSize: 8, themeManager_sort: 'default', themeManager_autoCapturePreview: false,
                themeManager_favorites: [names[0]], themeManager_usage: { [names[0]]: { count: 7, imported: 42 } },
                themeManager_characterThemeBindings: { qa_character: names[0] }, themeManager_chatFontThemeOffsets: { [names[0]]: 0.5 },
                themeManager_backgroundBindings: { [names[0]]: document.querySelector('#bg_menu_content .bg_example[bgfile]').getAttribute('bgfile') },
            };
            Object.assign(ctx.extensionSettings['theme-manager'], prefs);
            for (const [key, value] of Object.entries(prefs)) localStorage.setItem(key, JSON.stringify(value));
            await new Promise((resolve, reject) => {
                const request = indexedDB.open('ThemeManagerPreviewImages', 1);
                request.onupgradeneeded = () => request.result.createObjectStore('previewImages');
                request.onsuccess = () => {
                    const tx = request.result.transaction('previewImages', 'readwrite');
                    tx.objectStore('previewImages').put(new Blob([new Uint8Array(png)], { type: 'image/png' }), names[0]);
                    tx.oncomplete = () => { request.result.close(); resolve(); }; tx.onerror = () => reject(tx.error);
                };
            });
        }, { names, folders, original, png: [...png] });
        await save();
        await page.reload({ waitUntil: 'domcontentloaded' }); await ready();
        assert.equal(await page.evaluate(() => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_galleryColorFilter), '__all__', '非当前维度的旧收藏筛选也应持久化迁移');
        await open(); await search();
        assert.equal(await page.locator('[data-library-scope="favorites"]').getAttribute('aria-pressed'), 'false');
        await page.locator('#tm-groups-btn').click();
        await page.locator('[data-group-mode="color"]').click();
        await page.locator('[data-color-gran="6"]').click();
        await page.locator('[data-color-gran="12"]').click();
        await page.locator('[data-group-mode="custom"]').click();
        await close('.tm-library-sheet');
        await search();

        const renamed = names[0] + '-改名';
        page.once('dialog', dialog => dialog.accept(renamed));
        await menu(names[0], 'rename'); await exists(renamed);
        await page.waitForFunction(name => !!document.querySelector('.theme-item[data-value="' + name + '"]'), renamed);
        const writesBeforeMove = themeWrites.length;
        await menu(renamed, 'move');
        await page.locator('.tm-move-folder-chip[data-target-folder="' + folders[1] + '"]').click();
        const moved = renamed;
        await page.waitForFunction(({ name, folder }) => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_themeFolders[name]?.[0] === folder, { name: moved, folder: folders[1] });
        await exists(moved);
        await page.waitForFunction(name => !!document.querySelector('.theme-item[data-value="' + name + '"]'), moved);
        assert.equal(themeWrites.length, writesBeforeMove, '无痕移组不保存、改名或删除主题文件');
        assert.equal(await page.locator('dialog.tm-manager-popup[open]').count(), 1, '移动只关闭自己的子弹窗');
        const migrated = await page.evaluate(async name => {
            const store = SillyTavern.getContext().extensionSettings['theme-manager'];
            const db = await new Promise(resolve => { const request = indexedDB.open('ThemeManagerPreviewImages', 1); request.onsuccess = () => resolve(request.result); });
            const previewKeys = await new Promise(resolve => { const request = db.transaction('previewImages').objectStore('previewImages').getAllKeys(); request.onsuccess = () => resolve(request.result); }); db.close();
            return { usage: store.themeManager_usage[name], favorite: store.themeManager_favorites.includes(name), background: store.themeManager_backgroundBindings[name], character: store.themeManager_characterThemeBindings.qa_character, offset: store.themeManager_chatFontThemeOffsets[name], previewKeys };
        }, moved);
        assert.deepEqual(migrated.usage, { count: 7, imported: 42 }); assert(migrated.favorite); assert(migrated.background);
        assert.equal(migrated.character, moved); assert.equal(migrated.offset, 0.5); assert(migrated.previewKeys.includes(moved)); assert(!migrated.previewKeys.includes(names[0]));
        console.log('通过，独立窗口中的改名与移动保留使用记录、收藏、背景、角色、字号及预览关联');

        await page.evaluate(async name => { await SillyTavern.getContext().themes.apply(name); }, moved);
        await page.waitForSelector('#tm-current-thumbnail img');
        await menu(moved, 'preview');
        await page.waitForSelector('.tm-preview-stage img');
        const chooser = page.waitForEvent('filechooser');
        await page.locator('.tm-preview-dialog').getByRole('button', { name: /上传本地图/ }).click();
        await (await chooser).setFiles({ name: 'qa-preview.png', mimeType: 'image/png', buffer: png });
        await page.waitForFunction(async name => {
            const db = await new Promise(resolve => { const request = indexedDB.open('ThemeManagerPreviewImages', 1); request.onsuccess = () => resolve(request.result); });
            const blob = await new Promise(resolve => { const request = db.transaction('previewImages').objectStore('previewImages').get(name); request.onsuccess = () => resolve(request.result); }); db.close();
            return ['image/webp', 'image/jpeg'].includes(blob?.type);
        }, moved);
        await close('.tm-preview-dialog');
        await menu(moved, 'background');
        await page.locator('[data-menu-action="unbind"]').click();
        await page.waitForFunction(name => !SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_backgroundBindings[name], moved);
        assert.equal(await page.locator('dialog.tm-manager-popup[open]').count(), 1, '解绑只关闭绑定子弹窗');
        for (let i = 0; i < 2; i++) {
            await menu(moved, 'background');
            if (i) await page.locator('[data-menu-action="change"]').click();
            await page.waitForFunction(() => !document.querySelector('dialog.tm-manager-popup[open]') && document.querySelector('#Backgrounds').classList.contains('openDrawer'));
            await page.locator('#bg_menu_content .bg_example[bgfile]').first().click();
            await page.locator('dialog.tm-manager-popup[open]').waitFor({ state: 'visible' });
            await page.waitForFunction(name => !!SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_backgroundBindings[name], moved);
            assert(await page.locator('#user-settings-block').evaluate(drawer => drawer.classList.contains('closedDrawer')), '从独立窗口绑定后回到独立窗口');
        }
        console.log('通过，缓存缩略图、上传预览、背景解绑/绑定/更换及返回独立窗口');
        await page.locator('#tm-preview-settings-btn').click();
        await page.locator('[data-settings-action="font"]').click();
        await page.locator('.tm-font-lock-dialog').waitFor({ state: 'visible' });
        await close('.tm-font-lock-dialog');
        assert.equal(await page.locator('dialog.tm-manager-popup[open]').count(), 1);
        await page.locator('#tm-random-scope-btn').click();
        await page.keyboard.press('Escape');
        assert(await page.locator('#tm-floating-menu').isHidden());
        await page.locator('#day-night-profile-btn').click();
        await page.locator('dialog[open]:has(.day-night-profile-manager) .popup-button-cancel').click();
        await page.evaluate(({ other, current }) => {
            const item = document.querySelector('.theme-item[data-value="' + other + '"]');
            const target = item.querySelector('.theme-item-name');
            const touch = y => new Touch({ identifier: 1, target, clientX: 100, clientY: y });
            target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(150)] }));
            target.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, touches: [touch(200)] }));
            target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [touch(200)] }));
            target.click();
            item.querySelector('.tm-row-state').click();
            if (SillyTavern.getContext().themes.getActive()?.key !== current) throw new Error('滑动或行空白误切主题');
        }, { other: names[1], current: moved });

        await page.locator('#batch-edit-btn').click();
        await page.locator('#tm-manage-folders-btn').click();
        await page.locator('input[aria-label="搜索要管理的分组"]').fill(folders[1]);
        await page.locator('.tm-folder-option input[type="checkbox"]').check();
        await close('.tm-folders-sheet');
        assert.match(await page.locator('#tm-selection-summary').innerText(), /0 套主题 · 1 个文件夹/);
        assert(await page.locator('#batch-delete-btn').isDisabled()); assert(await page.locator('#batch-dissolve-btn').isEnabled());
        await page.locator('#batch-edit-btn').click();
        const folderAction = async (folder, action) => {
            await page.locator('#tm-groups-btn').click();
            await page.locator('.tm-library-sheet').getByRole('button', { name: '管理分组 / 选择文件夹' }).click();
            await page.getByRole('button', { name: '管理分组 ' + folder, exact: true }).click();
            await page.locator('.tm-action-sheet [data-menu-action="' + action + '"]').click();
            await close('.tm-folders-sheet');
        };
        const groupWrites = themeWrites.length;
        const groupUsage = await page.evaluate(name => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_usage[name], moved);
        const renamedFolder = folders[1] + '-新名称';
        page.once('dialog', dialog => dialog.accept(renamedFolder));
        await folderAction(folders[1], 'rename');
        await page.waitForFunction(({ name, folder }) => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_themeFolders[name]?.[0] === folder, { name: moved, folder: renamedFolder });
        page.once('dialog', dialog => dialog.accept());
        await folderAction(renamedFolder, 'dissolve');
        await page.waitForFunction(name => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_themeFolders[name]?.length === 0, moved);
        await exists(moved); await exists(names[1]);
        assert.equal(themeWrites.length, groupWrites, '文件夹改名和解散不写主题文件');
        assert.deepEqual(await page.evaluate(name => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_usage[name], moved), groupUsage);
        await page.locator('#batch-edit-btn').click();
        await page.locator('.theme-item[data-value="' + moved + '"] .theme-item-name').click();
        page.once('dialog', dialog => dialog.accept('测试新标签'));
        await page.locator('#batch-add-tag-btn').click();
        await page.waitForFunction(name => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_themeFolders[name]?.includes('测试新标签'), moved);
        page.once('dialog', dialog => dialog.accept('测试新标签'));
        await page.locator('#batch-delete-tag-btn').click();
        await page.waitForFunction(name => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_themeFolders[name]?.length === 0, moved);
        await page.locator('#batch-edit-btn').click();
        assert.equal(themeWrites.length, groupWrites, '增删标签不写主题文件');
        console.log('通过，无痕移组、文件夹改名与解散不写主题文件，主题及统计保留');
        page.once('dialog', dialog => dialog.dismiss()); await menu(moved, 'delete'); await exists(moved);
        await page.locator('#theme-gallery-toggle-btn').click();
        await page.waitForSelector('.theme-gallery-card');
        const layout = await page.locator('#theme-manager-panel').evaluate(panel => ({
            quick: panel.querySelector('.tm-quick-tools').getBoundingClientRect().height,
            filters: panel.querySelector('.tm-library-filters').getBoundingClientRect().height,
            titles: [...panel.querySelectorAll('.theme-gallery-caption .theme-item-name')].map(el => getComputedStyle(el).whiteSpace),
            client: panel.clientWidth, scroll: panel.scrollWidth,
        }));
        assert(layout.quick <= 36); assert(layout.filters <= 38); assert(layout.titles.every(value => value === 'nowrap')); assert(layout.scroll <= layout.client + 1);
        await page.screenshot({ path: path.join(output, 'compact-buttons.png') });
        await page.locator('#theme-gallery-toggle-btn').click();
        await page.waitForSelector('.theme-list .theme-item');
        await page.evaluate(async name => { await SillyTavern.getContext().themes.apply(name); }, names[1]);
        await page.waitForFunction(() => getComputedStyle(document.querySelector('#theme-manager-panel')).color === 'rgb(32, 32, 32)');
        await page.waitForTimeout(500);
        const light = await page.addStyleTag({ content: 'button{min-width:160px!important;font-size:30px!important;height:90px!important;padding:24px!important}' });
        assert.equal(await page.locator('#theme-manager-panel').evaluate(el => getComputedStyle(el).color), 'rgb(32, 32, 32)');
        await page.screenshot({ path: path.join(output, 'light-buttons.png') }); await light.evaluate(el => el.remove());
        await page.locator('dialog.tm-manager-popup > .popup-button-close').click();
        await page.waitForFunction(() => !!document.querySelector('#user-settings-block #theme-manager-panel'));
        assert(await page.locator('#theme-manager-content').evaluate(el => el.hidden), '关闭独立窗口恢复原折叠状态');
        assert.equal(await page.evaluate(() => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_collapsed), true);
        await open(); await search();
        page.once('dialog', dialog => dialog.accept());
        await menu(moved, 'delete');
        await page.waitForFunction(name => !SillyTavern.getContext().themes.list().some(theme => theme.key === name), moved);
        await page.waitForFunction(() => document.querySelectorAll('.theme-content .theme-item').length === 1);
        await page.locator('#tm-preview-settings-btn').click();
        await page.locator('[data-settings-action="data"]').click();
        const importChooser = page.waitForEvent('filechooser');
        await page.locator('#batch-import-btn').click();
        await (await importChooser).setFiles(['导入甲', '导入乙', ''].map((folder, i) => ({
            name: 'qa-import-' + i + '.json', mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify({ name: (folder ? '[' + folder + ']' : '') + names[1], main_text_color: '#12ab34', custom_css: '' })),
        })));
        await page.waitForFunction(() => document.querySelectorAll('.theme-content .theme-item').length === 3);
        const importState = await page.evaluate(async base => {
            const ctx = SillyTavern.getContext(), store = ctx.extensionSettings['theme-manager'];
            const { readThemeDocument } = await import('/scripts/named-resource-read.js');
            return { folders: [store.themeManager_themeFolders[base + '（2）'], store.themeManager_themeFolders[base + '（3）']], original: await readThemeDocument(base, { source: 'user' }), active: ctx.themes.getActive().key, stats: store.themeManager_usage[base + '（2）'] };
        }, names[1]);
        assert.deepEqual(importState.folders, [['导入甲'], ['导入乙']]);
        assert.equal(importState.original.main_text_color, '#202020', '带前缀导入与干净重名导入均不覆盖原件');
        assert.equal(importState.active, names[1], '批量导入不改变当前主题'); assert(importState.stats.imported > 0);
        await close('.tm-preview-settings-dialog');
        console.log('通过，批量导入清理前缀并保留分组，同批同名主题互不覆盖，干净重名跳过且当前主题保持不变');
        await page.locator('dialog.tm-manager-popup > .popup-button-close').click();
        assert.deepEqual(errors, []);
        console.log('通过，字号/随机范围/日夜入口、合成触摸防误触、文件夹选择、删除确认与取消、紧凑按钮、长名省略和折叠恢复；截图：' + output);
    } catch (error) {
        console.error(error, errors); await page.screenshot({ path: path.join(output, 'failure.png') }); console.error('截图目录：' + output); throw error;
    } finally {
        try {
            if (original) await page.evaluate(async ({ original, prefix }) => {
                const ctx = SillyTavern.getContext();
                for (const theme of ctx.themes.list().filter(theme => !theme.builtin && theme.name.includes(prefix))) await ctx.themes.delete(theme.name);
                await ctx.themes.apply(original.active.name, { source: original.active.source });
                const store = ctx.extensionSettings['theme-manager']; for (const key of Object.keys(store)) { localStorage.removeItem(key); delete store[key]; }
                Object.assign(store, original.settings); for (const [key, value] of Object.entries(store)) localStorage.setItem(key, JSON.stringify(value));
                const { saveSettingsDebounced } = await import('/script.js'); saveSettingsDebounced(); await saveSettingsDebounced.flush();
                const db = await new Promise(resolve => { const request = indexedDB.open('ThemeManagerPreviewImages', 1); request.onsuccess = () => resolve(request.result); });
                if (!db.objectStoreNames.contains('previewImages')) { db.close(); return; }
                await new Promise(resolve => { const tx = db.transaction('previewImages', 'readwrite'); const request = tx.objectStore('previewImages').openCursor(); request.onsuccess = () => { const cursor = request.result; if (cursor) { if (String(cursor.key).includes(prefix)) cursor.delete(); cursor.continue(); } }; tx.oncomplete = resolve; }); db.close();
            }, { original, prefix });
        } finally { await browser.close(); }
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
