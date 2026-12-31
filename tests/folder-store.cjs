const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 运行真实源码函数，隔离原生接口；覆盖浏览器大库回归不易稳定制造的迁移失败。
const source = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
const segment = (start, end) => {
    const a = source.indexOf(start), b = source.indexOf(end, a);
    assert(a >= 0 && b > a, '源码边界存在：' + start);
    return source.slice(a, b);
};
const mapKey = 'themeManager_themeFolders';
function fixture(server, local = {}) {
    const settings = { ...server };
    const storage = new Map(Object.entries(local).map(([k, v]) => [k, JSON.stringify(v)]));
    const options = ['[甲]同名', '[乙]同名', '同名', '[甲]失败', '[内置]只读'].map(value => ({ value }));
    const previews = new Map([['[甲]同名', 'preview-bytes']]);
    let renames = 0;
    const ctx = {
        JSON,
        THEME_FOLDER_MAP_KEY: mapKey, LEGACY_THEME_NAMES_KEY: 'legacyNames', serverStore: settings,
        localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
        saveSettingsDebounced() {}, console: { warn() {} }, toastr: { warning() {}, error() {} },
        originalSelect: { options }, isLuker: true, knownSelectThemeNames: new Set(),
        entryFor: key => options.some(o => o.value === key) ? { name: key, key, builtin: key === '[内置]只读' } : null,
        identityRenameTargets: new Set(), recentlyDeletedThemes: new Set(), markRecentlyDeleted: (set, value) => set.add(value),
        nativeThemes: { rename: async (oldName, newName) => {
            renames++;
            if (oldName === '[甲]失败') throw new Error('模拟 HTTP 503');
            options.find(o => o.value === oldName).value = newName;
            return { renamed: true, newName };
        } },
        selectedForBatch: new Set(['[甲]同名']), lastActive: '[甲]同名',
        usage: { '[甲]同名': { count: 7, imported: 42 } }, STATS_KEY: 'stats',
        favorites: ['[甲]同名'], FAVORITES_KEY: 'favorites',
        themeBackgroundBindings: { '[甲]同名': 'bg.png' }, THEME_BACKGROUND_BINDINGS_KEY: 'backgrounds',
        CHARACTER_THEME_BINDINGS_KEY: 'characters', DAY_NIGHT_PROFILES_KEY: 'profiles',
        dayNightProfiles: [{ dayTheme: '[甲]同名' }], saveDayNightProfiles() {},
        persistedPaletteSummaries: { '[甲]同名': { colors: ['#fff'] } }, queueSavePaletteSummaries() {},
        chatFontThemeOffsets: { '[甲]同名': 0.5 }, CHAT_FONT_THEME_OFFSETS_KEY: 'offsets',
        themeColorCache: {}, queueSaveThemeColorCache() {}, resolvedThemePaletteCache: new Map(),
        renameThemePreviewImage: async (oldName, newName) => {
            if (previews.has(oldName)) { previews.set(newName, previews.get(oldName)); previews.delete(oldName); }
        },
        findSelectOptionByValue: (select, name) => select.options.find(o => o.value === name),
    };
    settings.characters = { character: '[甲]同名' };
    vm.createContext(ctx);
    vm.runInContext([
        segment('function loadJSON(', 'function loadCollapseFlag('),
        segment('function stripThemeTagsBase(', 'function replaceTagInThemeName('),
        segment('function loadThemeFolderMap(', 'let allParsedThemes ='),
        segment('async function commitRename(', 'const recentlyDeletedBgFiles ='),
        segment('async function migrateThemeIdentity(', 'function migrateFolderIdentity('),
        segment('function updateThemeFolders(', 'async function moveThemesToTargetCategory('),
        'function readMap() { return JSON.parse(JSON.stringify(themeFolderMap)); }',
    ].join('\n'), ctx);
    return { ctx, storage, options, previews, renames: () => renames };
}

(async () => {
    const empty = fixture({ [mapKey]: {} }, { [mapKey]: { '同名': ['旧缓存'] } });
    assert.deepEqual(empty.ctx.readMap(), {}, '服务器显式空映射优先，不能恢复旧本地数据');
    const migrated = fixture({}, { [mapKey]: { '同名': ['本地分组'] } });
    assert.deepEqual(migrated.ctx.readMap()['同名'], ['本地分组'], '仅服务器缺字段时迁移本地旧数据');

    const { ctx, options, previews, renames } = empty;
    await ctx.normalizeLegacyThemeNames();
    assert.deepEqual(options.map(o => o.value), ['同名（2）', '同名（3）', '同名', '[甲]失败', '[内置]只读']);
    assert.equal(renames(), 3, '迁移跳过内置主题，失败项不删除');
    assert.deepEqual(ctx.readMap()['同名（2）'], ['甲']);
    assert.deepEqual(ctx.readMap()['同名（3）'], ['乙']);
    assert.deepEqual(ctx.readMap()['[甲]失败'], ['甲']);
    assert.equal(ctx.serverStore.legacyNames['[甲]同名'], '同名（2）', '保存明确的旧名对应关系，供旧备份恢复');
    assert.equal(ctx.serverStore.legacyNames['[甲]失败'], undefined, '失败迁移不保留错误对应关系');
    assert.deepEqual(ctx.usage['同名（2）'], { count: 7, imported: 42 });
    assert.equal(ctx.usage['[甲]同名'], undefined);
    assert.equal(ctx.lastActive, '同名（2）');
    assert(ctx.selectedForBatch.has('同名（2）'));
    assert.deepEqual(Array.from(ctx.favorites), ['同名（2）']);
    assert.equal(ctx.serverStore.characters.character, '同名（2）');
    assert.equal(ctx.chatFontThemeOffsets['同名（2）'], 0.5);
    assert.equal(ctx.themeBackgroundBindings['同名（2）'], 'bg.png');
    assert.equal(ctx.dayNightProfiles[0].dayTheme, '同名（2）');
    assert.equal(previews.get('同名（2）'), 'preview-bytes');
    assert(!previews.has('[甲]同名'));

    const before = options.map(o => o.value);
    ctx.updateThemeFolders(['同名（2）', '同名（3）'], tags => [...tags, '新增']);
    ctx.updateThemeFolders(['同名（2）'], tags => tags.filter(tag => tag !== '甲'));
    assert.deepEqual(ctx.readMap()['同名（2）'], ['新增']);
    assert.deepEqual(ctx.readMap()['同名（3）'], ['乙', '新增']);
    ctx.updateThemeFolders(['[甲]失败'], () => []);
    assert.deepEqual(Array.from(ctx.getRealFoldersForTheme('[甲]失败')), [], '显式清空覆盖尚未迁移的旧前缀');
    ctx.updateThemeFolders(['[内置]只读'], () => ['新分组']);
    assert.deepEqual(options.map(o => o.value), before, '分组操作不修改主题身份');
    assert.equal(renames(), 3, '分组操作不调用原生改名接口');
    assert.deepEqual(ctx.readMap()['[内置]只读'], undefined);
    let active = '切换后的主题', postChangeWrites = 0;
    Object.assign(ctx, {
        isLuker: false, getCurrentActiveThemeName: () => active,
        usageCount: key => ctx.usage[key]?.count || 0,
        sortMode: 'default', styleTimer: null, resortTimer: null,
        setTimeout() { return 1; }, clearTimeout() {},
        recordCurrentSystemModeAsHandled() {}, updateActiveState() {}, scheduleAutoCaptureForActiveTheme() {},
        sessionLiveThemes: new Map([[active, {}]]),
        applySessionLiveThemeToTavern: async () => { postChangeWrites++; },
    });
    vm.runInContext(segment('function onActiveThemeChanged()', 'if (isLuker && themeEventTypes?.THEME_UPDATED)'), ctx);
    ctx.onActiveThemeChanged(); ctx.onActiveThemeChanged();
    assert.equal(ctx.usage[active].count, 1, '真实切换计一次，重复事件不计数');
    assert.equal(postChangeWrites, 0, '切换事件之后不再回写原始 CSS');
    active = '仅改名的主题'; ctx.identityRenameTargets.add(active);
    ctx.onActiveThemeChanged();
    assert.equal(ctx.usage[active], undefined, '原生改名事件不计作切换');
    console.log('通过：服务器权威、旧本地迁移、重名保护、失败保留、内置只读、使用记录及关联迁移、纯映射分组操作');
    console.log('通过：重复切换计数、改名事件计数、切换事件后的 CSS 写入顺序');
})().catch(error => { console.error(error); process.exitCode = 1; });
