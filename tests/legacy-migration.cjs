const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
assert(process.env.THEME_MANAGER_TEST_URL, '请设置隔离环境地址 THEME_MANAGER_TEST_URL');
const root = path.resolve(process.env.THEME_MANAGER_SOURCE_ROOT || path.join(__dirname, '..'));
const prefix = 'TM-M4-' + Date.now();
const base = prefix + '-同名';
const legacy = ['[甲]' + base, '[乙]' + base];
const failed = '[甲]' + prefix + '-失败';
const mapKey = 'themeManager_themeFolders';

(async () => {
    const browser = await chromium.launch({ headless: true, ...(process.env.THEME_MANAGER_CHROME ? { executablePath: process.env.THEME_MANAGER_CHROME } : {}) });
    const page = await browser.newPage({ viewport: { width: 375, height: 850 }, isMobile: true, hasTouch: true });
    let original, failRename = true;
    const errors = [], mutations = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/sillytavern-theme-manager/*', route => {
        const name = new URL(route.request().url()).pathname.split('/').pop();
        return ['script.js', 'style.css'].includes(name) ? route.fulfill({ path: path.join(root, name) }) : route.continue();
    });
    await page.route('**/api/themes/rename', route => {
        const body = route.request().postDataJSON();
        if (body.oldName?.includes(prefix)) mutations.push(body);
        if (failRename && body.oldName === failed) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'QA rename failure' }) });
        return route.continue();
    });
    await page.addLocatorHandler(page.locator('dialog.perf-watchdog-popup[open]'), async popup => {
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
        await page.waitForSelector('dialog.tm-manager-popup[open] .theme-item', { timeout: 60000 });
    };
    try {
        await page.goto(process.env.THEME_MANAGER_TEST_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }); await ready();
        original = await page.evaluate(() => {
            const ctx = SillyTavern.getContext();
            return { settings: JSON.parse(JSON.stringify(ctx.extensionSettings['theme-manager'])), active: ctx.themes.getActive(), builtins: ctx.themes.list().filter(t => t.builtin).map(t => t.key) };
        });
        await page.evaluate(async ({ legacy, base, failed, mapKey }) => {
            const ctx = SillyTavern.getContext();
            for (const name of [...legacy, base, failed]) await ctx.themes.save(name, { name, main_text_color: '#eeeeee', blur_tint_color: '#303030', border_color: '#666666', custom_css: ':root { --qa-migration: 42; }' }, { saveSettings: false });
            await ctx.themes.apply(legacy[0]);
            await new Promise(resolve => setTimeout(resolve, 700));
            const prefs = {
                [mapKey]: {}, themeManager_collapsed: true, themeManager_wandEntry: true,
                themeManager_viewMode: 'folders', themeManager_listLayout: 'flat', themeManager_galleryPageSize: 8,
                themeManager_groupMode: 'custom', themeManager_galleryFilter: '__all__', themeManager_favoritesOnly: false,
                themeManager_autoCapturePreview: false, themeManager_sort: 'default',
                themeManager_favorites: [legacy[0]], themeManager_usage: { [legacy[0]]: { count: 7, imported: 42 } },
                themeManager_chatFontThemeOffsets: { [legacy[0]]: 0.5 }, themeManager_characterThemeBindings: { qa: legacy[0] },
            };
            Object.assign(ctx.extensionSettings['theme-manager'], prefs);
            for (const [key, value] of Object.entries(prefs)) localStorage.setItem(key, JSON.stringify(value));
            localStorage.setItem(mapKey, JSON.stringify({ [base]: ['不应复活的本地分组'] }));
        }, { legacy, base, failed, mapKey });
        await save(); await page.reload({ waitUntil: 'domcontentloaded' }); await ready(); await open();
        const state = await page.evaluate(({ prefix, mapKey }) => {
            const ctx = SillyTavern.getContext(), store = ctx.extensionSettings['theme-manager'];
            return { themes: ctx.themes.list().filter(t => t.name.includes(prefix)), builtins: ctx.themes.list().filter(t => t.builtin).map(t => t.key), store: JSON.parse(JSON.stringify(store)), active: ctx.themes.getActive() };
        }, { prefix, mapKey });
        assert.equal(state.themes.length, 4, '两个旧分组同名主题与干净原版均保留，失败项仍保留');
        const renamedA = state.themes.find(t => state.store[mapKey][t.key]?.includes('甲') && t.key !== failed).key;
        const renamedB = state.themes.find(t => state.store[mapKey][t.key]?.includes('乙')).key;
        assert(renamedA !== base && renamedB !== base && renamedA !== renamedB);
        assert(!state.themes.some(t => legacy.includes(t.key)));
        assert(state.themes.some(t => t.key === failed));
        assert.deepEqual(state.store.themeManager_usage[renamedA], { count: 7, imported: 42 });
        assert(state.store.themeManager_favorites.includes(renamedA));
        assert.equal(state.store.themeManager_characterThemeBindings.qa, renamedA);
        assert.equal(state.store.themeManager_chatFontThemeOffsets[renamedA], 0.5);
        assert.equal(state.active.key, renamedA);
        assert(!state.store[mapKey][base], '服务器空映射不与旧本地缓存合并');
        assert.deepEqual(state.builtins, original.builtins, '内置主题不参与清理');
        assert.equal(mutations.length, 3);
        const doc = await page.evaluate(async name => { const { readThemeDocument } = await import('/scripts/named-resource-read.js'); return await readThemeDocument(name, { source: 'user' }); }, renamedA);
        assert.equal(doc.custom_css, ':root { --qa-migration: 42; }', '原生改名保留完整主题内容');
        console.log('通过：真实原生接口清理旧前缀、重名保护、当前主题与统计/收藏/角色/字号继承、503 保留原件、内置主题只读');
        await page.locator('#tm-preview-settings-btn').click();
        await page.locator('[data-settings-action="data"]').click();
        const oldBackup = { themeManager_usage: { [legacy[0]]: { count: 9, imported: 43 } }, themeManager_favorites: [legacy[0]], themeManager_characterThemeBindings: { qa: legacy[0] } };
        const chooser = page.waitForEvent('filechooser');
        await page.locator('#tm-import-settings-btn').click();
        page.once('dialog', dialog => dialog.accept());
        await (await chooser).setFiles({ name: 'legacy-v03.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(oldBackup)) });
        await page.waitForFunction(name => SillyTavern.getContext().extensionSettings['theme-manager'].themeManager_usage[name]?.count === 9, renamedA);
        const imported = await page.evaluate(name => { const s = SillyTavern.getContext().extensionSettings['theme-manager']; return { stats: s.themeManager_usage[name], favorites: s.themeManager_favorites, character: s.themeManager_characterThemeBindings.qa }; }, renamedA);
        assert.deepEqual(imported.stats, { count: 9, imported: 43 });
        assert.deepEqual(imported.favorites, [renamedA]); assert.equal(imported.character, renamedA);
        assert.equal(mutations.length, 3, '导入旧备份只更新关联，不再次改名主题');
        console.log('通过：旧版备份使用明确对应关系恢复到迁移后的主题，同名主题不混淆');

        failRename = false;
        await save(); await page.reload({ waitUntil: 'domcontentloaded' }); await ready(); await open();
        await page.waitForFunction(name => !SillyTavern.getContext().themes.list().some(t => t.key === name), failed);
        const retried = await page.evaluate(({ prefix, mapKey }) => SillyTavern.getContext().extensionSettings['theme-manager'][mapKey][prefix + '-失败'], { prefix, mapKey });
        assert.deepEqual(retried, ['甲']);
        assert.equal(mutations.length, 4, '刷新只重试失败项，已经完成的主题不再迁移');
        assert.deepEqual(errors, []);
        console.log('通过：刷新恢复分组，失败项可重试，已完成迁移不重复执行，无 pageerror');
    } finally {
        try {
            if (original) await page.evaluate(async ({ prefix, original }) => {
                const ctx = SillyTavern.getContext();
                for (const t of ctx.themes.list().filter(t => !t.builtin && t.name.includes(prefix))) await ctx.themes.delete(t.name);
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
