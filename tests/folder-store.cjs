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
const pendingKey = 'pendingPreviews';
function fixture(server, local = {}) {
    const settings = { ...server };
    const storage = new Map(Object.entries(local).map(([k, v]) => [k, JSON.stringify(v)]));
    const options = ['[甲]同名', '[乙]同名', '同名', '[甲]失败', '[内置]只读'].map(value => ({ value }));
    const previews = new Map([['[甲]同名', 'preview-bytes']]);
    let renames = 0;
    let previewFailure = '';
    const ctx = {
        JSON,
        THEME_FOLDER_MAP_KEY: mapKey, LEGACY_THEME_NAMES_KEY: 'legacyNames', serverStore: settings,
        PENDING_PREVIEW_RENAMES_KEY: pendingKey,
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
        }, delete: async name => { options.splice(options.findIndex(o => o.value === name), 1); } },
        selectedForBatch: new Set(['[甲]同名']), lastActive: '[甲]同名',
        usage: { '[甲]同名': { count: 7, imported: 42 } }, STATS_KEY: 'stats',
        favorites: ['[甲]同名'], FAVORITES_KEY: 'favorites',
        themeBackgroundBindings: { '[甲]同名': 'bg.png' }, THEME_BACKGROUND_BINDINGS_KEY: 'backgrounds',
        CHARACTER_THEME_BINDINGS_KEY: 'characters', DAY_NIGHT_PROFILES_KEY: 'profiles',
        dayNightProfiles: [{ dayTheme: '[甲]同名' }], saveDayNightProfiles() { settings.profiles = ctx.dayNightProfiles; },
        persistedPaletteSummaries: { '[甲]同名': { colors: ['#fff'] } }, queueSavePaletteSummaries() {},
        chatFontThemeOffsets: { '[甲]同名': 0.5 }, CHAT_FONT_THEME_OFFSETS_KEY: 'offsets',
        themeColorCache: {}, queueSaveThemeColorCache() {}, resolvedThemePaletteCache: new Map(),
        themesWithPreviewImage: new Set(previews.keys()),
        getThemePreviewImage: async name => {
            if (previewFailure === 'read') throw new Error('模拟预览读取失败');
            return previews.get(name) || null;
        },
        saveThemePreviewImage: async (name, blob) => {
            if (previewFailure === 'write') throw new Error('模拟预览写入失败');
            previews.set(name, blob);
            ctx.themesWithPreviewImage.add(name);
        },
        deleteThemePreviewImage: async name => {
            if (previewFailure === 'delete') throw new Error('模拟旧预览删除失败');
            previews.delete(name);
            ctx.themesWithPreviewImage.delete(name);
        },
        findSelectOptionByValue: (select, name) => select.options.find(o => o.value === name),
    };
    settings.characters ??= { character: '[甲]同名' };
    vm.createContext(ctx);
    vm.runInContext([
        segment('function loadJSON(', 'function loadCollapseFlag('),
        segment('function stripThemeTagsBase(', 'function replaceTagInThemeName('),
        segment('function loadThemeFolderMap(', 'let allParsedThemes ='),
        segment('async function deleteTheme(', 'async function saveTheme('),
        segment('async function commitRename(', 'const recentlyDeletedBgFiles ='),
        segment('async function renameThemePreviewImage(', 'async function refreshPreviewImageKeysCache('),
        segment('async function migrateThemeIdentity(', 'function migrateFolderIdentity('),
        segment('async function autoHealOrphanedPreviewsAndBindings(', 'async function openDayNightProfileManager('),
        segment('function updateThemeFolders(', 'async function moveThemesToTargetCategory('),
        'function readMap() { return JSON.parse(JSON.stringify(themeFolderMap)); }',
    ].join('\n'), ctx);
    return { ctx, storage, options, previews, renames: () => renames, failPreviews: phase => { previewFailure = phase; } };
}

function assertAssociations(ctx, target) {
    assert.deepEqual(Array.from(ctx.favorites), [target]);
    assert.equal(ctx.themeBackgroundBindings[target], 'bg.png');
    assert.equal(ctx.serverStore.characters.character, target);
    assert.equal(ctx.dayNightProfiles[0].dayTheme, target);
    assert.equal(ctx.chatFontThemeOffsets[target], 0.5);
    assert(ctx.persistedPaletteSummaries[target]);
    assert.equal(ctx.usage[target].count, 7);
}

async function verifyPreviewFailures() {
    for (const phase of ['read', 'write', 'delete']) {
        const f = fixture({ [mapKey]: {} });
        f.failPreviews(phase);
        await f.ctx.normalizeLegacyThemeNames();
        assert.deepEqual(f.options.map(o => o.value), ['同名（2）', '同名（3）', '同名', '[甲]失败', '[内置]只读']);
        assertAssociations(f.ctx, '同名（2）');
        assert.equal(f.ctx.serverStore[pendingKey]['[甲]同名'], '同名（2）', phase + '故障持久保留预览重试记录');
        assert.equal(JSON.parse(f.storage.get(pendingKey))['[甲]同名'], '同名（2）');
        assert.equal(f.ctx.serverStore[pendingKey]['[甲]失败'], undefined, '原生改名失败不排入预览重试');
        await f.ctx.autoHealOrphanedPreviewsAndBindings(f.options);
        assertAssociations(f.ctx, '同名（2）');
        assert(!f.previews.has('同名'), '数据库故障期间不按基础名误迁移');
        f.failPreviews('');
        await f.ctx.autoHealOrphanedPreviewsAndBindings(f.options);
        assert.equal(f.previews.get('同名（2）'), 'preview-bytes');
        assert(!f.previews.has('[甲]同名'));
        assert(!f.previews.has('同名'));
        assert.deepEqual(JSON.parse(f.storage.get(pendingKey)), {}, '重试成功后清理记录');
    }

    const failed = fixture({ [mapKey]: {} });
    failed.failPreviews('read');
    assert.equal(await failed.ctx.commitRename('[甲]同名', '同名（2）'), true, '预览故障不把成功改名报告为失败');
    const reloaded = fixture(JSON.parse(JSON.stringify(failed.ctx.serverStore)));
    reloaded.options.splice(0, reloaded.options.length, ...failed.options.map(o => ({ ...o })));
    reloaded.previews.set('同名（2）', '用户后来上传的预览');
    reloaded.ctx.themesWithPreviewImage.add('同名（2）');
    await reloaded.ctx.autoHealOrphanedPreviewsAndBindings(reloaded.options);
    assert.equal(reloaded.previews.get('同名（2）'), '用户后来上传的预览', '跨刷新重试不覆盖目标已有预览');
    assert(!reloaded.previews.has('[甲]同名'));
    assert(reloaded.ctx.themesWithPreviewImage.has('同名（2）'));
    assert.deepEqual(JSON.parse(reloaded.storage.get(pendingKey)), {});

    const legacy = fixture({
        [mapKey]: { '同名（2）': ['用户后来调整的分组'] },
        legacyNames: { '[甲]同名': '同名（2）' },
    });
    legacy.options.splice(0, legacy.options.length, ...['同名（2）', '同名'].map(value => ({ value })));
    legacy.failPreviews('read');
    await legacy.ctx.autoHealOrphanedPreviewsAndBindings(legacy.options);
    assertAssociations(legacy.ctx, '同名（2）');
    assert.deepEqual(legacy.ctx.readMap()['同名（2）'], ['用户后来调整的分组'], '恢复旧版中断关联时保留后来调整的分组');
    assert.equal(legacy.ctx.serverStore[pendingKey]['[甲]同名'], '同名（2）');
    legacy.failPreviews('');
    await legacy.ctx.autoHealOrphanedPreviewsAndBindings(legacy.options);
    assert.equal(legacy.previews.get('同名（2）'), 'preview-bytes');
    assert(!legacy.previews.has('同名'));

    const chained = fixture({ [mapKey]: {} });
    chained.failPreviews('read');
    assert.equal(await chained.ctx.commitRename('[甲]同名', '同名（2）'), true);
    assert.equal(await chained.ctx.commitRename('同名（2）', '再次改名'), true);
    assert.equal(chained.ctx.serverStore[pendingKey]['[甲]同名'], '再次改名');
    chained.failPreviews('');
    await chained.ctx.autoHealOrphanedPreviewsAndBindings(chained.options);
    assert.equal(chained.previews.get('再次改名'), 'preview-bytes');
    assert(!chained.previews.has('同名（2）'));
    assertAssociations(chained.ctx, '再次改名');
    assert.deepEqual(JSON.parse(chained.storage.get(pendingKey)), {});

    const deleted = fixture({ [mapKey]: {}, [pendingKey]: { '[甲]同名': '已删除目标' }, legacyNames: { '[甲]同名': '已删除目标' } });
    deleted.options.splice(0, deleted.options.length, ...['同名', '已删除目标'].map(value => ({ value })));
    await deleted.ctx.deleteTheme('已删除目标');
    assert.equal(deleted.ctx.serverStore[pendingKey]['[甲]同名'], '已删除目标', '删除目标后保留精确记录，防止旧预览被同名主题认领');
    await deleted.ctx.autoHealOrphanedPreviewsAndBindings(deleted.options);
    assert.deepEqual(Array.from(deleted.ctx.favorites), ['[甲]同名'], '明确映射目标不存在时不猜测另一套同名主题');
    assert(!deleted.previews.has('同名'));

    const reused = fixture({ [mapKey]: {}, [pendingKey]: { '[甲]同名': '同名（2）' } });
    reused.options.push({ value: '同名（2）' });
    await reused.ctx.autoHealOrphanedPreviewsAndBindings(reused.options);
    assert(reused.previews.has('[甲]同名'), '旧名重新存在时保留其预览，不执行旧重试');
    assert(!reused.previews.has('同名（2）'));
    console.log('通过：预览读写删除故障隔离、跨刷新重试、目标预览保护、旧版中断恢复、连续改名与重名防串联');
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
    await verifyPreviewFailures();
    const dbContext = vm.createContext({ PREVIEW_DB_NAME: 'preview', PREVIEW_STORE_NAME: 'images', previewDbPromise: null });
    let opens = 0;
    dbContext.indexedDB = { open() {
        const request = { error: new Error('模拟数据库打开失败'), result: {} };
        const fail = ++opens === 1;
        queueMicrotask(() => fail ? request.onerror() : request.onsuccess());
        return request;
    } };
    vm.runInContext(segment('function openPreviewDB(', 'async function saveThemePreviewImage('), dbContext);
    await assert.rejects(dbContext.openPreviewDB(), /模拟数据库打开失败/);
    await dbContext.openPreviewDB();
    assert.equal(opens, 2, '打开数据库失败后可在同一页面重新尝试');
    console.log('通过：预览数据库打开失败后的连接重试');
})().catch(error => { console.error(error); process.exitCode = 1; });
