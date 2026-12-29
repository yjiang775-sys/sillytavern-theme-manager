const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

// 指向已安装本扩展的隔离 Luker 实例，测试会创建并清理带唯一前缀的主题。
assert(process.env.THEME_MANAGER_TEST_URL, '请设置隔离环境地址 THEME_MANAGER_TEST_URL');
const root = path.resolve(process.env.THEME_MANAGER_SOURCE_ROOT || path.join(__dirname, '..'));
const prefix = 'TM-P2-' + Date.now();
const folders = ['A', 'B', 'C'].map(letter => prefix + '-' + letter);
const fixtures = folders.flatMap((folder, group) => Array.from({ length: 6 }, (_, i) => ({
    folder,
    name: `${prefix}-${String.fromCharCode(65 + group)}${i + 1}`,
})));

(async () => {
    const browser = await chromium.launch({
        headless: true,
        ...(process.env.THEME_MANAGER_CHROME ? { executablePath: process.env.THEME_MANAGER_CHROME } : {}),
    });
    const page = await browser.newPage({ viewport: { width: 375, height: 850 }, isMobile: true, hasTouch: true });
    const errors = [];
    let originalState;
    page.on('pageerror', error => errors.push(error.message));
    await page.addLocatorHandler(page.locator('dialog.perf-watchdog-popup[open]'), async popup => {
        console.warn('宿主性能告警：', await popup.getAttribute('aria-label'));
        await page.evaluate(() => SillyTavern.getContext().getPerformanceWatchdog()?.muteForSession());
        await popup.locator('.popup-button-ok').click();
    });
    await page.route('**/sillytavern-theme-manager/*', route => {
        const file = new URL(route.request().url()).pathname.split('/').pop();
        return ['script.js', 'style.css'].includes(file)
            ? route.fulfill({ path: path.join(root, file) })
            : route.continue();
    });
    const folderTitle = folder => page.locator(`.theme-category[data-category-name="${folder}"] > .theme-category-title`);
    const checkbox = folder => folderTitle(folder).locator('.folder-select-checkbox');
    const checkFolder = async (folder, selected) => {
        assert.equal(await checkbox(folder).isChecked(), selected, folder + ' 复选框状态');
        assert.equal(await folderTitle(folder).evaluate(el => el.classList.contains('selected-for-batch')), selected, folder + ' 标题高亮');
    };
    const jump = async number => {
        const previousRow = await page.locator('.theme-list .theme-item').first().elementHandle();
        await page.locator('.theme-gallery-page-info').selectOption(String(number));
        await page.waitForFunction(row => !row.isConnected, previousRow);
        await previousRow.dispose();
        await page.waitForFunction(number => document.querySelector('.theme-gallery-page-info')?.value === String(number), number);
    };
    const names = () => page.evaluate(prefix => SillyTavern.getContext().themes.list()
        .filter(theme => theme.name.includes(prefix)).map(theme => theme.name).sort(), prefix);
    const toggleBatch = async () => {
        await page.locator('#batch-edit-btn').tap();
    };
    let confirmations = 0;
    let acceptNextConfirmation = false;
    page.on('dialog', dialog => {
        confirmations++;
        void (acceptNextConfirmation ? dialog.accept() : dialog.dismiss());
    });
    const dissolve = async accept => {
        acceptNextConfirmation = accept;
        const confirmation = page.waitForEvent('dialog');
        await page.locator('#batch-dissolve-btn').tap();
        assert.match((await confirmation).message(), /选中的 1 个文件夹/);
        acceptNextConfirmation = false;
    };
    try {
        await page.goto(process.env.THEME_MANAGER_TEST_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await page.waitForSelector('#theme-manager-panel', { state: 'attached', timeout: 60000 });
        originalState = await page.evaluate(() => {
            const ctx = SillyTavern.getContext();
            return { settings: JSON.parse(JSON.stringify(ctx.extensionSettings['theme-manager'])), active: ctx.themes.getActive() };
        });
        await page.evaluate(async ({ fixtures, folders }) => {
            const ctx = SillyTavern.getContext();
            const preferences = {
                themeManager_themeFolders: Object.fromEntries(fixtures.map(({ name, folder }) => [name, [folder]])),
                themeManager_viewMode: 'folders',
                themeManager_listLayout: 'grouped',
                themeManager_favoritesOnly: false,
                themeManager_groupMode: 'custom',
                themeManager_galleryFilter: '__all__',
                themeManager_galleryPageSize: 4,
                themeManager_sort: 'default',
                themeManager_categoryOrder: folders,
                themeManager_collapsedFolders: [],
                themeManager_mobileToolsCollapsed: false,
                themeManager_toolsCollapsed: false,
                themeManager_autoCapturePreview: false,
            };
            for (const [key, value] of Object.entries(preferences)) {
                ctx.extensionSettings['theme-manager'][key] = value;
                localStorage.setItem(key, JSON.stringify(value));
            }
            for (const { name } of fixtures) {
                const saved = await ctx.themes.save(name, { name, blur_tint_color: '#303030', border_color: '#606060', custom_css: '' }, { saveSettings: false });
                if (!saved) throw new Error('创建测试主题失败 ' + name);
            }
            const { saveSettingsDebounced } = await import('/script.js');
            saveSettingsDebounced();
            await saveSettingsDebounced.flush();
        }, { fixtures, folders });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#theme-manager-panel', { state: 'attached', timeout: 60000 });
        await page.addStyleTag({ content: '.lw-onb-backdrop,.uc-onboarding-backdrop{display:none!important}' });
        await page.evaluate(() => {
            document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
            if (!document.querySelector('#user-settings-block').classList.contains('openDrawer')) document.querySelector('#user-settings-button .drawer-toggle').click();
            if (document.querySelector('#theme-manager-content').hidden) document.querySelector('#tm-panel-toggle').click();
        });
        await page.locator('#theme-search-box').fill(prefix);
        await page.waitForFunction(prefix => {
            const rows = [...document.querySelectorAll('.theme-list .theme-item')];
            return rows.length === 4 && rows.every(row => row.dataset.value.includes(prefix));
        }, prefix);
        await toggleBatch();
        await checkbox(folders[0]).tap();
        await checkFolder(folders[0], true);
        await jump(2);
        await checkFolder(folders[0], true);
        await jump(3);
        await checkbox(folders[1]).tap();
        await jump(4);
        await checkbox(folders[2]).tap();
        await jump(1);
        await checkFolder(folders[0], true);
        await page.locator('#theme-search-box').fill(prefix + '-A');
        await page.waitForFunction(() => document.querySelector('.theme-gallery-page-info')?.options.length === 2);
        await checkFolder(folders[0], true);
        await page.locator('#theme-search-box').fill(prefix);
        await page.waitForFunction(() => document.querySelector('.theme-gallery-page-info')?.options.length === 5);
        await page.locator('#tm-groups-btn').tap();
        await page.locator(`[data-group-filter="${folders[1]}"]`).tap();
        await page.waitForFunction(() => document.querySelector('.theme-gallery-page-info')?.options.length === 2);
        await checkFolder(folders[1], true);
        await page.locator('#tm-groups-btn').tap();
        await page.locator('[data-group-filter="__all__"]').tap();
        await page.waitForFunction(() => document.querySelector('.theme-gallery-page-info')?.options.length === 5);
        await page.locator('.theme-gallery-page-size').selectOption('8');
        await page.waitForFunction(() => document.querySelectorAll('.theme-list .theme-item').length === 8);
        await checkFolder(folders[0], true);
        await page.locator('.theme-gallery-page-size').selectOption('4');
        await page.waitForFunction(() => document.querySelectorAll('.theme-list .theme-item').length === 4);
        await checkbox(folders[0]).tap();
        await checkFolder(folders[0], false);
        await jump(3);
        await checkFolder(folders[1], true);
        await jump(4);
        await checkFolder(folders[2], true);
        await checkbox(folders[2]).tap();
        await jump(5);
        await checkFolder(folders[2], false);
        console.log('通过，跨页文件夹选择和取消选择保持复选框与高亮一致');

        await jump(1);
        await checkFolder(folders[0], false);
        const before = await names();
        await dissolve(false);
        assert.equal(confirmations, 1);
        assert.deepEqual(await names(), before, '取消解散不得改动主题');
        await jump(3);
        await checkFolder(folders[1], true);
        await page.setViewportSize({ width: 1280, height: 900 });
        await jump(4);
        await jump(3);
        await checkFolder(folders[1], true);
        await page.setViewportSize({ width: 375, height: 850 });
        await jump(1);
        await dissolve(true);
        await page.waitForFunction(({ prefix, folder }) => {
            const entries = SillyTavern.getContext().themes.list().filter(theme => theme.name.includes(prefix));
            const map = SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_themeFolders; return entries.length === 18 && entries.every(theme => !(map[theme.name] || []).includes(folder));
        }, { prefix, folder: folders[1] });
        assert.equal(confirmations, 2);
        const expected = fixtures.map(({ name }) => name).sort();
        const memberships = await page.evaluate(() => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_themeFolders);
        for (const fixture of fixtures) assert.deepEqual(memberships[fixture.name], fixture.folder === folders[1] ? [] : [fixture.folder]);
        assert.deepEqual(await names(), expected, '仅仍选中的文件夹应被解散，包含该文件夹在其他页的主题');
        await page.waitForFunction(() => !document.querySelector('.folder-select-checkbox:checked'));
        assert.equal(await page.locator('.theme-category-title.selected-for-batch').count(), 0);
        await checkbox(folders[0]).tap();
        await checkFolder(folders[0], true);
        await toggleBatch();
        await toggleBatch();
        await checkFolder(folders[0], false);
        await jump(2);
        await jump(1);
        await checkFolder(folders[0], false);
        assert(await page.locator('#batch-dissolve-btn').isDisabled(), '无文件夹选择时禁用解散');
        assert.equal(confirmations, 2, '退出批量模式后不得保留隐藏的文件夹选择');
        assert.deepEqual(await names(), expected);
        assert.deepEqual(errors, [], '浏览器不得出现 pageerror');
        console.log('通过，取消解散保留选择，确认解散仅处理仍选中的文件夹，退出批量模式清空选择');
    } catch (error) {
        console.error('回归现场', await page.evaluate(() => ({ rows: document.querySelectorAll('.theme-list .theme-item').length, text: document.querySelector('.theme-content')?.innerText.slice(0, 300), preferences: SillyTavern.getContext().extensionSettings['theme-manager'] })), errors);
        throw error;
    } finally {
        try {
            if (originalState) await page.evaluate(async ({ prefix, originalState }) => {
                const ctx = SillyTavern.getContext();
                for (const theme of ctx.themes.list().filter(theme => !theme.builtin && theme.name.includes(prefix))) await ctx.themes.delete(theme.name);
                if (originalState.active) await ctx.themes.apply(originalState.active.name, { source: originalState.active.source });
                const store = ctx.extensionSettings['theme-manager'];
                Object.keys(store).forEach(key => { localStorage.removeItem(key); delete store[key]; });
                Object.assign(store, originalState.settings);
                for (const [key, value] of Object.entries(store)) localStorage.setItem(key, JSON.stringify(value));
                const { saveSettingsDebounced } = await import('/script.js');
                saveSettingsDebounced();
                await saveSettingsDebounced.flush();
            }, { prefix, originalState });
        } finally {
            await browser.close();
        }
    }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
