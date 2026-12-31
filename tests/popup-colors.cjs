const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(process.env.THEME_MANAGER_SOURCE_ROOT || path.join(__dirname, '..'));
const source = fs.readFileSync(path.join(root, 'script.js'), 'utf8');
function segment(start, end) {
    const offset = source.indexOf(start);
    assert(offset >= 0, start);
    const finish = source.indexOf(end, offset);
    assert(finish > offset, end);
    return source.slice(offset, finish);
}
function colorContext() {
    const reads = [], fetched = [];
    const context = vm.createContext({
        isLuker: true,
        themesWithPreviewImage: new Set(['with-preview']),
        themeBackgroundBindings: {},
        persistedPaletteSummaries: {
            'with-preview': { blur_tint_color: 'blue', border_color: 'blue' },
            'without-preview': { blur_tint_color: 'blue', border_color: 'blue' },
        },
        themeColorCache: {}, VALID_COLOR_12_SET: new Set(['红色', '蓝色', '灰色']),
        parseCssColorToRgba: value => value === 'blue' ? { r: 0, g: 0, b: 255, a: 1 } : value === 'red' ? { r: 200, g: 0, b: 0, a: 1 } : null,
        getThemePreviewImage: async name => { reads.push(name); return {}; },
        URL: { createObjectURL: () => 'blob:preview', revokeObjectURL() {} },
        loadLocalImgForColorSample: async () => ({}),
        sampleImageElementRgb: image => image ? [{ r: 200, g: 0, b: 0, w: 1 }] : null,
        fetchFullThemeFromServer: async name => { fetched.push(name); return { blur_tint_color: 'red', border_color: 'red' }; },
        summarizeThemeColorsOnly: document => document,
        resolvedThemePaletteCache: new Map(), queueSavePaletteSummaries() {},
        getResolvedOfflinePalette: async name => {
            context.persistedPaletteSummaries[name] ??= { blur_tint_color: 'blue' };
            return {};
        },
        buildPaletteVirtualSamples: () => [{ r: 0, g: 0, b: 255, w: 1 }],
        queueSaveThemeColorCache() {},
    });
    vm.runInContext(segment('function srgbToOklch(', 'let sharedColorSampleCanvas'), context);
    vm.runInContext(segment('function classifyUi(', 'function getThemeCachedColor12Sync('), context);
    return { context, reads, fetched };
}

test('截图颜色优先于页面配色；有效缓存不重复读图', async () => {
    const { context, reads, fetched } = colorContext();
    assert.equal(await context.classifySingleThemeColor('with-preview'), '红色');
    assert.equal(await context.classifySingleThemeColor('with-preview'), '红色');
    assert.deepEqual(reads, ['with-preview']);
    context.sampleImageElementRgb = () => [{ r: 0, g: 0, b: 255, w: 1 }];
    assert.equal(await context.classifySingleThemeColor('with-preview', { force: true }), '蓝色');
    assert.equal(reads.length, 2, '更换预览后强制重算不沿用旧颜色');
    assert.deepEqual(fetched, [], '有效截图在强制重算时也不下载完整主题');
});

test('统一弹窗参数保留原选项和回调，并添加专用类名与轻量动画设置', () => {
    let received;
    const callback = () => {};
    const context = vm.createContext({ hostCallGenericPopup: (...args) => { received = args; return 'popup-task'; } });
    vm.runInContext(segment('function callGenericPopup(', 'const FAVORITES_KEY'), context);
    assert.equal(context.callGenericPopup('content', 'display', null, { className: 'tm-manager-popup', large: true, onOpen: callback }), 'popup-task');
    assert.deepEqual(received.slice(0, 3), ['content', 'display', null]);
    assert.equal(received[3].className, 'tm-popup tm-manager-popup');
    assert.equal(received[3].animation, 'none');
    assert.equal(received[3].large, true);
    assert.equal(received[3].onOpen, callback);
});

test('无截图、截图损坏及首次读取主题时使用页面配色兜底', async () => {
    const { context, reads } = colorContext();
    assert.equal(await context.classifySingleThemeColor('without-preview'), '蓝色');
    assert.equal(reads.length, 0);
    context.getThemePreviewImage = async () => { throw new Error('损坏预览'); };
    assert.equal(await context.classifySingleThemeColor('with-preview'), '蓝色');
    assert.equal(await context.classifySingleThemeColor('new-theme'), '蓝色');
});

test('旧版页面优先缓存会重新识别截图', async () => {
    const { context, reads } = colorContext();
    context.themeColorCache['with-preview'] = {
        c12: '蓝色', sig: JSON.stringify([2, '1', '', 'blue', 'blue', null, null, null, null, null]),
    };
    assert.equal(await context.classifySingleThemeColor('with-preview'), '红色');
    assert.equal(reads.length, 1);
});

test('有效截图的识色缓存不受页面配色和绑定背景变化影响', async () => {
    const { context, reads } = colorContext();
    assert.equal(await context.classifySingleThemeColor('with-preview'), '红色');
    context.persistedPaletteSummaries['with-preview'] = { blur_tint_color: 'red' };
    context.themeBackgroundBindings['with-preview'] = 'changed.png';
    assert.equal(context.buildThemeColorSignature('with-preview'), context.themeColorCache['with-preview'].sig);
    assert.equal(await context.classifySingleThemeColor('with-preview'), '红色');
    assert.equal(reads.length, 1);
});

test('损坏截图的页面配色兜底缓存仍随页面配色变化更新', async () => {
    const { context } = colorContext();
    context.getThemePreviewImage = async () => null;
    assert.equal(await context.classifySingleThemeColor('with-preview'), '蓝色');
    context.persistedPaletteSummaries['with-preview'] = { blur_tint_color: 'red' };
    assert.equal(await context.classifySingleThemeColor('with-preview'), '红色');
});

test('截图丢失、读取失败或解码失败时，强制扫描刷新旧页面配色', async () => {
    for (const failure of ['missing', 'read-error', 'decode-error']) {
        const { context, fetched } = colorContext();
        context.getThemePreviewImage = async () => {
            if (failure === 'read-error') throw new Error('预览读取失败');
            return failure === 'missing' ? null : {};
        };
        if (failure === 'decode-error') context.loadLocalImgForColorSample = async () => null;
        assert.equal(await context.classifySingleThemeColor('with-preview'), '蓝色');
        assert.deepEqual(fetched, [], '普通识色可以使用已有页面配色');
        const oldSignature = context.themeColorCache['with-preview'].sig;
        context.resolvedThemePaletteCache.set('with-preview::', { baseBg: 'blue' });
        Object.assign(context, {
            colorScanRunId: 0, allParsedThemes: [{ value: 'with-preview' }],
            nativeThemes: { list: () => [{ key: 'with-preview' }] },
            content: { hidden: false }, themeGroupMode: 'color', isScanningThemeColors: false,
            colorScanStatusEl: {}, hasInitializedThemeList: true,
            localStorage: { setItem() {} }, THEME_COLOR_CACHE_KEY: 'colors',
            setTimeout: callback => callback(), buildThemeUI: async () => {},
            toastr: { warning() {}, success() {} },
        });
        vm.runInContext(segment('async function ensureAllThemeColorsClassified(', 'async function startBackgroundBindingForTheme('), context);
        await context.ensureAllThemeColorsClassified({ force: true });
        assert.deepEqual(fetched, ['with-preview'], failure + ' 时读取最新主题一次');
        assert.equal(context.persistedPaletteSummaries['with-preview'].blur_tint_color, 'red');
        assert.equal(context.themeColorCache['with-preview'].c12, '红色');
        assert.equal(context.themeColorCache['with-preview'].fromPreview, false);
        assert.notEqual(context.themeColorCache['with-preview'].sig, oldSignature);
        assert.equal(context.resolvedThemePaletteCache.size, 0);
    }
});

test('截图及最新主题均读取失败时保留已有页面配色兜底', async () => {
    const { context } = colorContext();
    context.getThemePreviewImage = async () => null;
    context.fetchFullThemeFromServer = async () => null;
    assert.equal(await context.classifySingleThemeColor('with-preview', { force: true }), '蓝色');
    assert.equal(context.persistedPaletteSummaries['with-preview'].blur_tint_color, 'blue');
    assert.equal(context.themeColorCache['with-preview'].fromPreview, false);
});

test('截图识色和强制重算均不预先下载截图主题的完整 JSON', async () => {
    for (const force of [false, true]) {
        const fetched = [], classified = [];
        const context = vm.createContext({
            colorScanRunId: 0, allParsedThemes: [{ value: 'preview' }, { value: 'plain' }],
            isLuker: true, nativeThemes: { list: () => [{ key: 'preview' }, { key: 'plain' }] },
            themesWithPreviewImage: new Set(['preview']), persistedPaletteSummaries: {},
            themeColorCache: {}, VALID_COLOR_12_SET: new Set(),
            content: { hidden: false }, themeGroupMode: 'color', isScanningThemeColors: false,
            colorScanStatusEl: {}, hasInitializedThemeList: true,
            fetchFullThemeFromServer: async name => { fetched.push(name); return {}; },
            summarizeThemeColorsOnly: () => ({}), queueSavePaletteSummaries() {},
            classifySingleThemeColor: async name => { classified.push(name); },
            localStorage: { setItem() {} }, THEME_COLOR_CACHE_KEY: 'colors',
            setTimeout: callback => callback(), resolvedThemePaletteCache: new Map(),
            buildThemeUI: async () => {}, toastr: { warning() {}, success() {} },
        });
        vm.runInContext(segment('async function ensureAllThemeColorsClassified(', 'async function startBackgroundBindingForTheme('), context);
        await context.ensureAllThemeColorsClassified({ force });
        assert.deepEqual(fetched, ['plain']);
        assert.deepEqual(classified, ['preview', 'plain']);
    }
});

test('魔法棒窗口在慢初始化完成前显示，关闭后还原面板和折叠状态', async () => {
    let finishInit, closePopup, shown = false, restored = false, collapsed;
    const context = vm.createContext({
        managerWindowOpen: false, managerWindowTask: null, content: { hidden: true },
        managerPanel: { before() {}, classList: { add() {}, remove() {} } },
        document: {
            createComment: () => ({ replaceWith() { restored = true; } }),
            createElement: () => ({ appendChild() {} }),
        },
        closeFloatingMenu() {}, setCollapsed: value => { collapsed = value; }, POPUP_TYPE: { DISPLAY: 1 },
        ensureThemeListInitialized: () => new Promise(resolve => { finishInit = resolve; }),
        callGenericPopup: () => { shown = true; return new Promise(resolve => { closePopup = resolve; }); },
        toastr: { error() {} }, console,
    });
    vm.runInContext(segment('async function openManagerFromWand(', 'function syncWandEntry('), context);
    const task = context.openManagerFromWand();
    await new Promise(setImmediate);
    const openedBeforeInit = shown;
    finishInit();
    await new Promise(setImmediate);
    closePopup();
    await task;
    assert(openedBeforeInit, '窗口不应等待 IndexedDB、旧名迁移或预览内容');
    assert(restored);
    assert.equal(collapsed, true);
    assert.equal(context.managerWindowOpen, false);
});
