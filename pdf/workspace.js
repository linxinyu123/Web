// Workspace shell. This source is appended to the reader by prepare_workspace.py.
// The two live panes are reused; inactive tabs keep detached, bounded snapshots.
const PREF_KEY = 'dualpdf:workspace:preferences';
const TABS_KEY = 'dualpdf:workspace:tabs';
const safeRead = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } };
const safeWrite = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
const workspacePrefs = { theme: 'system', readingMode: 'original', fileView: 'list', starred: [], ...safeRead(PREF_KEY, {}) };
if (!Array.isArray(workspacePrefs.starred)) workspacePrefs.starred = [];
const readingModes = ['original', 'dark', 'invert', 'paper'];
if (!readingModes.includes(workspacePrefs.readingMode)) workspacePrefs.readingMode = 'original';
let tabDragHook = null, labelAlignHook = null;
const workspace = { tabs: [], closed: [], active: null, section: 'recent', serial: 0, queue: Promise.resolve(), recent: [], views: [], renderToken: 0, busy: false, dragId: null };
const paneLoad = Object.fromEntries(Object.entries(panes).map(([side, pane]) => [side, pane.loadFile.bind(pane)]));
const documentKeys = ['file','docId','pdf','loadingTask','scale','layoutScale','zoomMode','currentPage','models','plane','baseSurfaceW','baseSurfaceH','planeOffsetX','canvasBytes','textCache','surfaceW','surfaceH'];
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const filePicker = $('#workspaceFile');
let homeRenderTimer;

function enqueueWorkspace(action) {
  const next = workspace.queue.then(action);
  workspace.queue = next.catch(error => { console.error('Workspace operation failed', error); toast(error?.message || '操作未完成，请重试。', true); });
  return workspace.queue;
}
function activeWorkspaceTab() { return workspace.tabs.find(tab => tab.id === workspace.active) || null; }
function saveWorkspaceTabs() {
  safeWrite(TABS_KEY,{version:2,active:workspace.active,section:workspace.section,tabs:workspace.tabs.map(describeTab),closed:workspace.closed.map(describeTab)});
}
function describeTab(tab){return {id:tab.id,mode:tab.mode,layout:tab.id===workspace.active?appState.layout:tab.layout,readingMode:tab.readingMode,sources:Object.fromEntries(['left','right'].filter(side=>tab.sources[side]?.docId).map(side=>[side,{docId:tab.sources[side].docId,name:tab.sources[side].file?.name||tab.sources[side].name||'PDF'}]))};}
function tabTitle(tab) {
  const a = tab.sources.left?.file.name, b = tab.sources.right?.file.name;
  return a && b ? `${a.replace(/\.pdf$/i,'')} ↔ ${b.replace(/\.pdf$/i,'')}` : a || b || (tab.mode === 'compare' ? '双栏对读' : '正在打开…');
}
function renderWorkspaceTabs(focusId = null) {
  const container = $('#tabList');
  for (const node of container.querySelectorAll('.document-tab')) node.remove();
  const fragment = document.createDocumentFragment();
  for (const tab of workspace.tabs) {
    const node = document.createElement('div');
    node.className = 'workspace-tab document-tab'; node.id = `tab-${tab.id}`; node.dataset.tabId = tab.id;
    node.setAttribute('role','tab'); node.setAttribute('aria-controls','readerPanel');
    node.setAttribute('aria-selected', String(workspace.active === tab.id));
    node.tabIndex = workspace.active === tab.id ? 0 : -1;
    node.title = tabTitle(tab);
    node.innerHTML = icon(tab.mode === 'compare' ? 'compare' : 'file'); if (tab.loading) node.setAttribute('aria-busy','true');
    const label = document.createElement('span'); label.textContent = tabTitle(tab);
    const close = document.createElement('button'); close.className = 'tab-close'; close.dataset.closeTab = tab.id;
    close.setAttribute('aria-label', `关闭 ${tabTitle(tab)}`); close.title = '关闭标签（Alt + W）'; close.tabIndex = -1; close.innerHTML = icon('close');
    node.append(label,close); fragment.append(node);
  }
  container.append(fragment);
  const active=activeWorkspaceTab(),expected=active?['left','right'].filter(side=>active.sources[side]):[];
  $('#readerPanel').classList.toggle('tab-preparing',!!active&&(active.loading||(active.mode==='single'&&!expected.length)||expected.some(side=>panes[side].docId!==active.sources[side].docId||!panes[side].pdf||panes[side].documentOpening)));
  $('#homeTab').setAttribute('aria-selected', String(!workspace.active));
  $('#homeTab').tabIndex = workspace.active ? -1 : 0;
  if (workspace.active) $('#readerPanel').setAttribute('aria-labelledby', `tab-${workspace.active}`);
  document.title = workspace.active ? `${tabTitle(activeWorkspaceTab())} · 对读` : '对读 · PDF 工作空间';
  syncPdfNavigator();
  if (focusId) (focusId === 'home' ? $('#homeTab') : document.getElementById(`tab-${focusId}`))?.focus({preventScroll:true});
  if (workspace.active) document.getElementById(`tab-${workspace.active}`)?.scrollIntoView({block:'nearest',inline:'nearest'});
  tabDragHook?.(); labelAlignHook?.(); markClippedTabTitles();
}
// Tab titles fade only when they are really cut off; re-checked whenever tab widths change.
function markClippedTabTitles(){for(const span of document.querySelectorAll('#tabList .workspace-tab>span:not(.tab-close)'))span.classList.toggle('is-clipped',span.scrollWidth>span.clientWidth+1)}
if('ResizeObserver' in window)new ResizeObserver(()=>markClippedTabTitles()).observe(document.querySelector('#tabList'));
function viewOf(pane) {
  return { scale: pane.scale, zoomMode: pane.zoomMode, currentPage: pane.currentPage, scrollTop: pane.viewer.scrollTop, scrollLeft: pane.viewer.scrollLeft, anchor:pane.getScrollAnchor(), viewportRevision: 2 };
}
function stopPaneActivity(pane) {
  pane.cancelTouch?.();
  if (pane.zoomPreviewActive) pane.commitWheelZoom();
  ++pane.generation;
  for (const field of ['viewSaveTimer','wheelZoomTimer','sharpTimer','scrollIdleTimer','geometryTimer','controlsTimer','scrollRenderTimer','refineTimer']) { clearTimeout(pane[field]); pane[field] = 0; }
  for (const field of ['scrollRaf','resizeRaf','panRaf']) { cancelAnimationFrame(pane[field]); pane[field] = 0; }
  if (pane.memoryPruneHandle) { if ('cancelIdleCallback' in window) cancelIdleCallback(pane.memoryPruneHandle); else clearTimeout(pane.memoryPruneHandle); pane.memoryPruneHandle = 0; }
  pane.isScrolling = false; pane.panState = null; pane.syncEcho = null; pane.motionRange = "";
  pane.dropAllDetails?.();
  for (const model of pane.models) { pane.cancelModelRender(model); pane.cancelTextWork(model); }
  pane.viewer.classList.remove('panning','zoom-preview');
}
function capturePane(pane) {
  if (!pane.file) return null;
  if (pane.geometryDirtyModels.size) pane.flushGeometryUpdates();
  const view = viewOf(pane);
  pane.persistView();
  stopPaneActivity(pane);
  const snapshot = Object.fromEntries(documentKeys.map(key => [key,pane[key]]));
  snapshot.view = view;
  snapshot.style = pane.pagesEl.getAttribute('style') || '';
  snapshot.fragment = document.createDocumentFragment();
  while (pane.pagesEl.firstChild) snapshot.fragment.append(pane.pagesEl.firstChild);
  // Parked pages retain a small preview, never full-resolution page bitmaps.
  for (const model of snapshot.models) {
    if (model.canvas.width > 1) {
      const preview = document.createElement('canvas'); preview.className = 'pdf-bitmap';
      preview.width = 120; preview.height = Math.max(1, Math.round(model.canvas.height * 120 / model.canvas.width));
      preview.getContext('2d').drawImage(model.canvas,0,0,preview.width,preview.height);
      model.canvas.replaceWith(preview); model.canvas.width = model.canvas.height = 1; model.canvas = preview;
      model.renderedScale = 0; model.canvasBytes = preview.width * preview.height * 4;
    }
  }
  snapshot.canvasBytes = snapshot.models.reduce((sum, model) => sum + model.canvasBytes, 0);
  pane.file = pane.docId = pane.pdf = pane.loadingTask = pane.plane = null;
  pane.models = []; pane.renderingModels = new Set(); pane.textRenderingModels = new Set(); pane.textModels = new Set(); pane.geometryDirtyModels = new Set();
  pane.textCache = new LruTextCache(CFG.TEXT_CACHE_PAGES); pane.canvasBytes = 0;
  pane.currentPage = 0; pane.pageInput.value = '0'; pane.totalEl.textContent = '/ 0';
  pane.nameEl.textContent = `打开${pane.side === 'left' ? '左' : '右'}侧 PDF`;
  pane.showEmpty();
  return snapshot;
}
function restorePane(pane, snapshot) {
  ++pane.generation;
  for (const key of documentKeys) pane[key] = snapshot[key];
  pane.wheelZoomTargetScale = pane.scale;
  pane.renderingModels = new Set(); pane.textRenderingModels = new Set(); pane.textModels = new Set(pane.models.filter(m=>m.textReady)); pane.geometryDirtyModels = new Set();
  pane.pagesEl.replaceChildren(snapshot.fragment);
  pane.pagesEl.classList.remove('empty-surface'); pane.pagesEl.setAttribute('style',snapshot.style);
  pane.paneEl.classList.add('loaded'); pane.nameEl.textContent = pane.file.name; pane.nameEl.title = pane.file.name;
  pane.pageInput.value = String(pane.currentPage); pane.totalEl.textContent = `/ ${pane.pdf.numPages}`;
  pane.updateZoomUI(); pane.setStatus(`${pane.pdf.numPages} 页 · ${formatBytes(pane.file.size)}`);
  pane.refreshViewportMetrics();
  if(pane.zoomMode==='fit-width')pane.fitWidth({propagate:false,persist:false});
  else pane.updateSurfaceGeometry(pane.layoutScale);
  if(snapshot.view.anchor)pane.restoreLocalAnchor(snapshot.view.anchor);
  else {pane.viewer.scrollTop = snapshot.view.scrollTop; pane.viewer.scrollLeft = snapshot.view.scrollLeft;}
  pane.onResize(); pane.renderNearViewport(); pane.scheduleSharpRender();
}
function parkCurrentTab() {
  const tab = activeWorkspaceTab();
  if (!tab) return;
  if (document.body.classList.contains('zen')) setZen(false);
  closePdfNavigator();
  resetSearch(); $('#searchPanel').hidden = true; refreshSearchOverlayLayout(); clearMirrorSelection();
  for (const side of ['left','right']) {
    const snapshot = capturePane(panes[side]);
    if (snapshot) { tab.snapshots[side] = snapshot; tab.sources[side].view = snapshot.view; }
  }
  tab.layout = appState.layout; tab.lastUsed = Date.now();
}
async function disposeSnapshot(snapshot) {
  if (!snapshot) return;
  for (const model of snapshot.models) { model.canvas.width = model.canvas.height = 1; model.textLayer?.cancel?.(); }
  try { await snapshot.loadingTask?.destroy(); } catch {}
  snapshot.fragment.replaceChildren(); snapshot.models.length = 0;
}
async function evictWorkspaceCache() {
  const warm = workspace.tabs.filter(tab => tab.id !== workspace.active && Object.values(tab.snapshots).some(Boolean)).sort((a,b) => b.lastUsed-a.lastUsed);
  for (const tab of warm.slice(2)) {
    for (const side of ['left','right']) { await disposeSnapshot(tab.snapshots[side]); tab.snapshots[side] = null; }
  }
}
async function showWorkspaceHome(section = workspace.section) {
  if(section==='all')section='recent';
  parkCurrentTab(); workspace.active = null; workspace.section = section;
  $('#readerPanel').hidden = true; $('#homePanel').hidden = false; document.body.dataset.view = 'home';
  if (document.body.classList.contains('zen')) setZen(false);
  document.querySelectorAll('[data-section]').forEach(button => {
    const selected = button.dataset.section === section; button.classList.toggle('active',selected);
    if (selected) button.setAttribute('aria-current','page'); else button.removeAttribute('aria-current');
  });
  const title = section === 'starred' ? '我的收藏' : '主页';
  $('#sectionBreadcrumb').textContent = title; $('#recentTitle').textContent = section === 'starred' ? '我的收藏' : '最近打开';
  $('.feature-row').hidden=section!=='recent';
  renderWorkspaceTabs(); saveWorkspaceTabs();
  await renderRecentFiles(); await evictWorkspaceCache();
}
// ── Paint holding (Chrome model) ───────────────────────────────────────────
// Switching documents never shows an empty or half-sharp reading area: the current screen is frozen — DOM clone
// plus the pixels of every visible canvas — and replaced in a single frame once the next document's visible pages
// have real bitmaps. The tab strip itself switches immediately.
let paintHold=null;
function holdPaint(){
  if(paintHold){paintHold.started=performance.now();return}
  const body=$('.workspace-body'),r=body.getBoundingClientRect();if(!r.width||!r.height)return;
  const frame=body.cloneNode(true);
  for(const layer of frame.querySelectorAll('.textLayer'))layer.replaceChildren();
  const cover=document.createElement('div');cover.className=document.documentElement.classList.contains('restoring')?'paint-hold boot':'paint-hold';cover.inert=true;cover.setAttribute('aria-hidden','true');
  Object.assign(cover.style,{left:`${r.left}px`,top:`${r.top}px`,width:`${r.width}px`,height:`${r.height}px`});
  cover.append(frame);document.body.append(cover);
  const from=[...body.querySelectorAll('canvas')],to=[...frame.querySelectorAll('canvas')];
  from.forEach((canvas,i)=>{
    const copy=to[i];if(!copy||canvas.width<2)return;
    const b=canvas.getBoundingClientRect();if(b.bottom<r.top||b.top>r.bottom||b.right<r.left||b.left>r.right)return;
    copy.width=canvas.width;copy.height=canvas.height;copy.getContext('2d',{alpha:false}).drawImage(canvas,0,0);
  });
  // Some layout depends on body[data-view]/[data-layout], which flip the moment the switch starts.
  // Pin what those rules control on the copy, so the frozen screen keeps exactly the layout it was captured with.
  for(const sel of ['.workspace-sidebar','.workspace-stage','.mobile-dock','.mobile-open-fab','.main','.pane','.pane-toolbar','.divider']){
    const a=[...body.querySelectorAll(sel)],b=[...frame.querySelectorAll(sel)];
    a.forEach((el,i)=>{const copy=b[i];if(!copy)return;const c=getComputedStyle(el);
      for(const prop of ['display','grid-template-columns','grid-template-rows','width','flex'])copy.style.setProperty(prop,c.getPropertyValue(prop),'important')});
  }
  const scrollers=s=>[...body.querySelectorAll(s)],clones=s=>[...frame.querySelectorAll(s)];
  for(const sel of ['.home-panel','.viewer','.sidebar-scroll','.recent-files']){
    const a=scrollers(sel),b=clones(sel);a.forEach((el,i)=>{if(b[i]){b[i].scrollTop=el.scrollTop;b[i].scrollLeft=el.scrollLeft}});
  }
  paintHold={cover,started:performance.now(),frame:0};
}
function readerSettled(){
  if(document.body.dataset.view!=='reader')return true;
  if($('#readerPanel').classList.contains('tab-preparing'))return false;
  for(const side of ['left','right']){
    const pane=panes[side];if(pane.paneEl.hidden||!pane.pdf)continue;
    if(pane.documentOpening)return false;
    if(pane.modelsInViewport(0).some(model=>!(model.renderedScale>0)||model.canvas?.width<2))return false;
  }
  return true;
}
function releasePaintHold(){
  if(!paintHold||paintHold.frame)return;
  const tick=()=>{
    if(!paintHold)return;
    // Never freeze longer than a moment: a slow document shows its own progress after 1.2 s.
    if(readerSettled()||performance.now()-paintHold.started>1200){paintHold.cover.remove();paintHold=null;return}
    paintHold.frame=requestAnimationFrame(tick);
  };
  paintHold.frame=requestAnimationFrame(tick);
}
async function activateWorkspaceTab(id, { focus = false } = {}) {
  if (workspace.active === id) return;
  const tab = workspace.tabs.find(item => item.id === id); if (!tab) return;
  holdPaint();
  parkCurrentTab(); workspace.active = id; tab.lastUsed = Date.now();
  document.body.dataset.view = 'reader'; $('#homePanel').hidden = true; $('#readerPanel').hidden = false;
  setLayout(tab.layout || (tab.mode === 'compare' ? 'dual' : 'left'),false);
  applyReadingMode(tab.readingMode,false); renderWorkspaceTabs(focus ? id : null);
  if(!Object.values(tab.snapshots).some(snapshot=>snapshot?.pdf))await nextFrame();
  for (const side of ['left','right']) {
    const snapshot = tab.snapshots[side]; tab.snapshots[side] = null;
    if (snapshot?.pdf) restorePane(panes[side],snapshot);
    else if (tab.sources[side]) await loadTabSource(tab,side);
  }
  refreshSessionHint(); renderWorkspaceTabs(); saveWorkspaceTabs(); releasePaintHold(); await evictWorkspaceCache();
}
function createWorkspaceTab(mode = 'single') {
  const tab = { id:`w${Date.now().toString(36)}${++workspace.serial}`, mode, sources:{}, snapshots:{}, readingMode:workspacePrefs.readingMode, layout:mode === 'compare' ? 'dual' : 'left', lastUsed:Date.now(), loading:false };
  workspace.tabs.push(tab); return tab;
}
async function loadTabSource(tab, side, persistBlob = false) {
  const source = tab.sources[side]; if (!source) return;
  tab.loading = true; renderWorkspaceTabs();
  try {
    await paneLoad[side](source.file,{ docId:source.docId, restoreState:source.view, persistBlob, silent:true });
    source.docId = panes[side].docId; source.view = viewOf(panes[side]); source.pages = panes[side].pdf.numPages;
    setTimeout(() => enqueueWorkspace(() => cacheRecentMetadata(source,side)),850);
  } catch (error) {
    toast(`无法打开「${source.file.name}」：${error?.message || '文件可能已损坏'}`,true);
    // A failed parse must leave no half-open document or worker in the live pane.
    await panes[side].destroyDocument(); delete tab.sources[side];
  } finally { tab.loading = false; renderWorkspaceTabs(); }
}
async function cacheRecentMetadata(source, side) {
  try {
    const rec = await dbGetDoc(source.docId); if (!rec) return;
    rec.pages = source.pages;
    // Only capture a matching document; a delayed thumbnail task cannot read another tab.
    const pane = panes[side];
    if (pane.docId === source.docId && pane.models[0]?.canvas?.width > 1) {
      const canvas = pane.models[0].canvas, thumb = document.createElement('canvas');
      thumb.width = 100; thumb.height = Math.round(canvas.height*100/canvas.width);
      thumb.getContext('2d').drawImage(canvas,0,0,thumb.width,thumb.height); rec.thumbnail = thumb.toDataURL('image/webp',.65);
    }
    await dbPutDoc(rec);
  } catch { /* Saving a thumbnail is optional, opening the PDF is not. */ }
}
async function openWorkspaceFiles(files, { compare = false, targetSide = null, forceSide = false, inPlace = false, insertAt = null } = {}) {
  const valid = Array.from(files).filter(file => /\.pdf$/i.test(file.name) || file.type === 'application/pdf');
  if (!valid.length) { toast('请选择 PDF 格式的文件。',true); return; }
  for (let index=0;index<valid.length;index++) {
    const file = valid[index];
    if (!file.size) { toast(`「${file.name}」是空文件。`,true); continue; }
    const docId = await makeDocId(file);
    let tab = activeWorkspaceTab();
    let side = targetSide || 'left';
    const fillCompare = tab && targetSide && (forceSide || tab.mode === 'compare' || appState.layout === 'dual');
    if (fillCompare) {
      if (!inPlace) tab.mode = 'compare';
      if (panes[side].file) await panes[side].destroyDocument();
    } else {
      const existing = workspace.tabs.find(item => item.mode === 'single' && item.sources.left?.docId === docId);
      if (existing && !compare) { await activateWorkspaceTab(existing.id); continue; }
      tab = createWorkspaceTab(compare ? 'compare' : 'single');
      if (insertAt !== null) { workspace.tabs.pop(); workspace.tabs.splice(Math.min(insertAt++,workspace.tabs.length),0,tab); }
      await activateWorkspaceTab(tab.id);
      side = 'left';
    }
    let savedView = await dbGetView(docId,side).catch(() => null);
    if (!savedView && side === 'left') savedView = await dbGetView(docId,'right').catch(() => null);
    tab.sources[side] = {file,docId,view:savedView};
    // A hidden pane never paints its first screen, so show both panes before loading.
    if (fillCompare && !inPlace && appState.layout !== 'dual') { tab.layout = 'dual'; setLayout('dual',false); }
    await loadTabSource(tab,side,true);
    if (!tab.sources.left && !tab.sources.right && tab.mode === 'single') {
      await closeWorkspaceTab(tab.id); continue;
    }
    if (compare && valid[index+1]) {
      const rightFile = valid[++index], rightId = await makeDocId(rightFile);
      tab.sources.right = {file:rightFile,docId:rightId,view:await dbGetView(rightId,'right').catch(() => null)};
      await loadTabSource(tab,'right',true); tab.layout = 'dual'; setLayout('dual',false);
    }
    renderWorkspaceTabs(); saveWorkspaceTabs();
  }
  await evictWorkspaceCache();
}
async function closeWorkspaceTab(id) {
  const index = workspace.tabs.findIndex(tab => tab.id === id); if (index < 0) return;
  const tab = workspace.tabs[index], active = workspace.active === id;
  if (active) { parkCurrentTab(); workspace.active = null; }
  if(Object.keys(tab.sources).length){workspace.closed.unshift({...tab,snapshots:{}});workspace.closed.length=Math.min(8,workspace.closed.length);}
  for (const side of ['left','right']) await disposeSnapshot(tab.snapshots[side]);
  workspace.tabs.splice(index,1);
  if (active) {
    const next = workspace.tabs[Math.min(index,workspace.tabs.length-1)];
    if (next) await activateWorkspaceTab(next.id,{focus:true}); else await showWorkspaceHome();
  }
  renderWorkspaceTabs(); saveWorkspaceTabs();
}
async function openRecentDoc(id) {
  const existing = workspace.tabs.find(tab => tab.mode === 'single' && tab.sources.left?.docId === id);
  if (existing) { await activateWorkspaceTab(existing.id); return; }
  const record = await dbGetDoc(id);
  if (!record?.blob) { toast('此文件副本已不可用，请重新选择 PDF。',true); filePicker.click(); return; }
  const file = new File([record.blob],record.name,{type:record.type || 'application/pdf',lastModified:record.lastModified || 0});
  const tab = createWorkspaceTab(); tab.sources.left = {file,docId:id,view:await dbGetView(id,'left').catch(() => null)};
  await activateWorkspaceTab(tab.id);
  if (!tab.sources.left) await closeWorkspaceTab(tab.id);
}

function relativeOpened(timestamp) {
  const elapsed = Math.max(0,Date.now()-timestamp);
  if (elapsed < 60000) return '刚刚打开';
  if (elapsed < 3600000) return `${Math.floor(elapsed/60000)} 分钟前`;
  const today = new Date(); today.setHours(0,0,0,0);
  if (timestamp >= today.getTime()) return `今天 ${new Date(timestamp).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}`;
  if (timestamp >= today.getTime()-86400000) return '昨天';
  return new Date(timestamp).toLocaleDateString('zh-CN',{month:'short',day:'numeric'});
}
async function renderRecentFiles() {
  const token = ++workspace.renderToken;
  try {
    const [docs,views] = await Promise.all([dbGetDocs(),idb('views','readonly',store => store.getAll())]);
    if (token !== workspace.renderToken) return;
    workspace.recent = docs; workspace.views = views || [];
    paintRecentFiles();
    const list=$('#recentFiles');list.classList.remove('pending');list.removeAttribute('aria-busy');
  } catch {
    if (token !== workspace.renderToken) return;
    $('#recentFiles').classList.remove('pending');
    $('#recentFiles').innerHTML = `<div class="files-empty"><span class="empty-file-icon">${icon('folder')}</span><h3>文件历史暂时不可用</h3><p>你仍可打开 PDF 阅读。请检查浏览器是否允许本站保存本地数据。</p><button class="text-button" data-action="open">打开 PDF ${icon('arrow')}</button></div>`;
  }
}
function paintRecentFiles() {
  const filter = $('#fileSearch').value.trim().toLocaleLowerCase();
  const order = $('#fileSort').value;
  const starred = new Set(workspacePrefs.starred);
  $('#starCount').textContent = workspace.recent.filter(doc => starred.has(doc.id)).length;
  let docs = workspace.recent.filter(doc => (!filter || doc.name.toLocaleLowerCase().includes(filter)) && (workspace.section !== 'starred' || starred.has(doc.id)));
  if (order === 'name') docs.sort((a,b) => a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
  if (order === 'size') docs.sort((a,b) => b.size-a.size);
  $('#fileCountLabel').textContent = `${docs.length} 份文件`;
  const container = $('#recentFiles'); container.classList.toggle('grid-view',workspacePrefs.fileView === 'grid');
  document.querySelectorAll('[data-view-mode]').forEach(button => button.setAttribute('aria-pressed',String(button.dataset.viewMode === workspacePrefs.fileView)));
  if (!docs.length) {
    const title = filter ? '没有找到匹配的文件' : workspace.section === 'starred' ? '暂无收藏文件' : '暂无最近文件';
    const subtitle = filter ? '试试其他文件名，或打开一份新的 PDF。' : workspace.section === 'starred' ? '点击文件旁的星标，即可加入收藏。' : '打开的 PDF 会保存在这里，并记住上次阅读的位置。';
    container.innerHTML = `<div class="files-empty"><span class="empty-file-icon">${icon(workspace.section === 'starred' ? 'star':'folder')}</span><h3>${title}</h3><p>${subtitle}</p><button class="text-button" data-action="open">打开 PDF 文件 ${icon('arrow')}</button></div>`;
    return;
  }
  const fragment = document.createDocumentFragment();
  if (workspacePrefs.fileView !== 'grid') {
    const header = document.createElement('div'); header.className = 'file-table-head'; header.setAttribute('aria-hidden','true');
    header.innerHTML = '<span>文件名称</span><span class="file-size">文件大小</span><span class="file-date">上次打开</span><span class="file-progress">阅读进度</span><span>操作</span>'; fragment.append(header);
  }
  for (const doc of docs) {
    const view = workspace.views.filter(item => item.docId === doc.id).sort((a,b) => (b.updated||0)-(a.updated||0))[0];
    const row = document.createElement('div'); row.className = 'file-row';
    const open = document.createElement('button'); open.className = 'file-open'; open.title = `打开 ${doc.name}`;
    open.dataset.recentId = doc.id;
    const badge = document.createElement('span'); badge.className = 'file-type-icon'; badge.innerHTML = icon('file'); badge.setAttribute('aria-hidden','true');
    const name = document.createElement('span'); name.className = 'file-name';
    const strong = document.createElement('strong'); strong.textContent = doc.name;
    const small = document.createElement('small'); small.textContent = doc.pages ? `${doc.pages} 页 · 本地文档` : 'PDF 文档 · 本地保存';
    name.append(strong,small);
    if (workspacePrefs.fileView === 'grid') {
      const preview=document.createElement('span'); preview.className='file-preview';
      if(doc.thumbnail){const image=document.createElement('img'); image.src=doc.thumbnail; image.alt=''; image.loading='lazy'; image.width=100; image.height=130;preview.append(image);}
      else{preview.classList.add('is-placeholder');preview.append(badge);}
      open.append(preview,name);
    } else open.append(badge,name);
    const size = document.createElement('span'); size.className='file-size'; size.textContent=formatBytes(doc.size || 0);
    const date = document.createElement('span'); date.className='file-date'; date.textContent=relativeOpened(doc.lastOpened||0); date.title = formatTime(doc.lastOpened);
    const progress = document.createElement('span'); progress.className='file-progress'; progress.textContent = view ? `第 ${view.currentPage} 页` : '未阅读';
    const actions = document.createElement('div'); actions.className='file-actions';
    const favorite = document.createElement('button'); favorite.dataset.starId=doc.id; favorite.classList.toggle('is-starred',starred.has(doc.id));
    favorite.title=starred.has(doc.id)?'取消收藏':'加入收藏'; favorite.setAttribute('aria-label',`${favorite.title} ${doc.name}`); favorite.setAttribute('aria-pressed',String(starred.has(doc.id))); favorite.innerHTML=icon('star');
    const remove = document.createElement('button'); remove.dataset.removeId=doc.id; remove.title='从最近文件移除'; remove.setAttribute('aria-label',`从最近文件移除 ${doc.name}`); remove.innerHTML=icon('trash');
    actions.append(favorite,remove); row.append(open,size,date,progress,actions); fragment.append(row);
  }
  container.replaceChildren(fragment);
}
let removedRecord = null;
async function removeRecentDoc(id) {
  const rec = await dbGetDoc(id); if (!rec) return;
  const views = workspace.views.filter(view => view.docId === id);
  await dbDeleteDoc(id); removedRecord = {rec,views};
  await renderRecentFiles(); toast(`已移除「${rec.name}」`);
  const undo = document.createElement('button'); undo.className='toast-action'; undo.textContent='撤销';
  undo.onclick = () => enqueueWorkspace(async () => { const removed = removedRecord; if (!removed) return; await dbPutDoc(removed.rec); for (const view of removed.views) await dbPutView(view); removedRecord=null; await renderRecentFiles(); toast('已恢复文件与阅读进度'); });
  $('#toast').append(undo); clearTimeout(toastTimer); toastTimer=setTimeout(() => { $('#toast').className='toast'; removedRecord=null; },10000);
}
async function restoreWorkspaceTabList() {
  const saved = safeRead(TABS_KEY,[]);
  const entries=Array.isArray(saved)?saved:Array.isArray(saved.tabs)?saved.tabs:[];
  for (const entry of entries.slice(0,60)) {
    if (!entry || !['single','compare'].includes(entry.mode)) continue;
    const sources = {};
    for (const side of ['left','right']) {
      if (!entry.sources?.[side]?.docId) continue;
      const rec = await dbGetDoc(entry.sources[side].docId).catch(() => null);
      if (rec?.blob) sources[side] = {docId:rec.id,file:new File([rec.blob],rec.name,{type:'application/pdf',lastModified:rec.lastModified||0}),view:await dbGetView(rec.id,side).catch(() => null)};
    }
    if (!Object.keys(sources).length && entry.mode!=='compare') continue;
    const tab=createWorkspaceTab(entry.mode); tab.sources=sources; tab.readingMode=readingModes.includes(entry.readingMode)?entry.readingMode:workspacePrefs.readingMode;
    if(typeof entry.id==='string'&&/^w[a-z0-9]+$/i.test(entry.id)&&!workspace.tabs.some(other=>other!==tab&&other.id===entry.id))tab.id=entry.id;
    if(['left','right','dual'].includes(entry.layout))tab.layout=entry.layout;
  }
  if(!Array.isArray(saved)&&Array.isArray(saved.closed))workspace.closed=saved.closed.filter(tab=>tab&&['single','compare'].includes(tab.mode)&&tab.sources).slice(0,8);
  renderWorkspaceTabs();
  return Array.isArray(saved)?{}:saved;
}
async function reopenClosedTab(){
  const previous=workspace.closed.shift();if(!previous){toast('没有可恢复的已关闭标签。');return;}
  const tab=createWorkspaceTab(previous.mode);tab.layout=previous.layout||tab.layout;tab.readingMode=previous.readingMode||workspacePrefs.readingMode;
  for(const side of ['left','right']){
    const source=previous.sources[side];if(!source?.docId)continue;
    if(source.file)tab.sources[side]={...source};
    else{const record=await dbGetDoc(source.docId).catch(()=>null);if(record?.blob)tab.sources[side]={docId:record.id,file:new File([record.blob],record.name,{type:'application/pdf',lastModified:record.lastModified||0}),view:await dbGetView(record.id,side).catch(()=>null)};}
  }
  if(!Object.keys(tab.sources).length&&tab.mode!=='compare'){workspace.tabs=workspace.tabs.filter(item=>item!==tab);toast('文件副本已移除，无法恢复此标签。',true);saveWorkspaceTabs();return;}
  await activateWorkspaceTab(tab.id,{focus:true});saveWorkspaceTabs();
}

function applyWorkspaceTheme(choice, persist = true) {
  workspacePrefs.theme = ['light','dark','system'].includes(choice)?choice:'system';
  const dark = workspacePrefs.theme === 'dark' || (workspacePrefs.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark?'dark':'light';
  $('meta[name="theme-color"]').content=dark?'#121A24':'#F5F5F7';
  $('#themeBtn').innerHTML=icon(dark?'sun':'moon'); $('#themeBtn').setAttribute('aria-label',dark?'切换到浅色主题':'切换到深色主题');
  document.querySelectorAll('[data-theme-choice]').forEach(button => button.setAttribute('aria-pressed',String(button.dataset.themeChoice===workspacePrefs.theme)));
  if (persist) safeWrite(PREF_KEY,workspacePrefs);
}
function applyReadingMode(mode, persist = true) {
  const value=readingModes.includes(mode)?mode:'original';
  $('#readerPanel').dataset.readingMode=value;
  const active=activeWorkspaceTab(); if (active) active.readingMode=value;
  document.querySelectorAll('button[data-reading-mode]').forEach(button => button.setAttribute('aria-pressed',String(button.dataset.readingMode===value)));
  const modeButton=$('#readingModeBtn');
  if (modeButton) { modeButton.setAttribute('aria-pressed',String(value!=='original')); modeButton.title=`PDF 颜色：${{original:'原始颜色',dark:'柔和深色',invert:'完全反色',paper:'暖色纸张'}[value]}（点击切换深色，右侧设置可选全部模式）`; }
  if (persist) { workspacePrefs.readingMode=value; safeWrite(PREF_KEY,workspacePrefs); saveWorkspaceTabs(); }
}
function openPreferences() { applyReadingMode(activeWorkspaceTab()?.readingMode || workspacePrefs.readingMode,false); $('#preferencesDialog').showModal(); }
function createReaderActions() {
  const actions=$('#readerToolsRight');
  const mode=document.createElement('button'); mode.id='readingModeBtn'; mode.className='reader-mode-button'; mode.setAttribute('aria-label','切换 PDF 深色阅读'); mode.innerHTML=icon('moon')+'<span class="button-label">深色阅读</span>';
  mode.onclick=()=>applyReadingMode($('#readerPanel').dataset.readingMode==='original'?'dark':'original');
  const settings=document.createElement('button'); settings.id='readerPreferencesBtn'; settings.title='阅读颜色与界面偏好'; settings.setAttribute('aria-label','阅读偏好'); settings.innerHTML=icon('settings'); settings.onclick=openPreferences;
  const download=document.createElement('button'); download.title='下载当前 PDF'; download.setAttribute('aria-label','下载当前 PDF'); download.innerHTML=icon('download');
  download.onclick=()=>{const pane=panes[appState.activeSide];if(!pane.file){toast('请先打开一份 PDF。');return}const url=URL.createObjectURL(pane.file),link=document.createElement('a');link.href=url;link.download=pane.file.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000)};
  const images=document.createElement('button');images.id='pdfImageExportBtn';images.title='将当前 PDF 转为高清图片';images.setAttribute('aria-label','PDF 转图片');images.innerHTML=icon('image')+'<span class="button-label">转图片</span>';images.onclick=openImageExport;
  actions.prepend(mode,images,settings,download);
}
createReaderActions();
initImageExport();
for(const pane of Object.values(panes))installPdfTouch(pane);
restoreHistoryDoc=(rec,side,{silent=false}={})=>enqueueWorkspace(async()=>{
  if(!rec?.blob){toast('此历史文件没有保存副本，请重新选择 PDF。',true);return;}
  closeHistory();
  let tab=activeWorkspaceTab();
  if(!tab){tab=createWorkspaceTab('compare');await activateWorkspaceTab(tab.id);}
  tab.mode='compare';tab.layout='dual';setLayout('dual',false);
  if(panes[side].file)await panes[side].destroyDocument();
  tab.sources[side]={file:new File([rec.blob],rec.name,{type:'application/pdf',lastModified:rec.lastModified||0}),docId:rec.id,view:await dbGetView(rec.id,side).catch(()=>null)};
  await loadTabSource(tab,side);saveWorkspaceTabs();renderWorkspaceTabs();
});
function setupReaderOverflow(){
  const actions=$('#readerToolsRight'),menu=document.createElement('div');menu.id='readerMoreMenu';menu.className='reader-overflow';menu.hidden=true;menu.setAttribute('role','group');menu.setAttribute('aria-label','全部阅读工具');$('#readerPanel').append(menu);
  const more=document.createElement('button');more.id='readerMoreBtn';more.title='全部阅读工具';more.setAttribute('aria-label','全部阅读工具');more.setAttribute('aria-expanded','false');more.innerHTML=icon('more');actions.append(more);
  const items=[['readerPreferencesBtn','阅读偏好'],['syncMenuBtn','双栏联动设置'],['fitAll','适合页面宽度'],['zenBtn','专注阅读'],['fullBtn','浏览器全屏']].map(([id,label])=>({button:document.getElementById(id),label}));
  const download=actions.querySelector('[aria-label="下载当前 PDF"]');items.push({button:download,label:'下载当前 PDF'});
  items.push({button:$('#readingModeBtn'),label:'深色阅读',narrowOnly:true},{button:$('#pdfImageExportBtn'),label:'PDF 转图片',narrowOnly:true});
  for(const item of items){const label=document.createElement('span');label.className='overflow-label';label.textContent=item.label;item.button.append(label);}
  function close(){menu.hidden=true;more.setAttribute('aria-expanded','false');}
  function arrange(){const compact=matchMedia('(max-width:1100px)').matches,narrow=matchMedia('(max-width:500px)').matches;for(const {button,narrowOnly} of items)((narrowOnly?narrow:compact)?menu:actions).append(button);if(!narrow)actions.prepend($('#readingModeBtn'),$('#pdfImageExportBtn'));more.hidden=!compact;close();}
  more.onclick=()=>{menu.hidden=!menu.hidden;more.setAttribute('aria-expanded',String(!menu.hidden));};
  menu.addEventListener('click',event=>{if(event.target.closest('button'))close()});
  document.addEventListener('pointerdown',event=>{if(!event.target.closest('#readerMoreMenu,#readerMoreBtn'))close()});
  document.addEventListener('keydown',event=>{if(event.key==='Escape')close()});
  for(const query of ['(max-width:1100px)','(max-width:500px)'])matchMedia(query).addEventListener('change',arrange);arrange();
}
setupReaderOverflow();
applyWorkspaceTheme(workspacePrefs.theme,false); applyReadingMode(workspacePrefs.readingMode,false);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{if(workspacePrefs.theme==='system')applyWorkspaceTheme('system',false)});
$('#themeBtn').onclick=()=>applyWorkspaceTheme(document.documentElement.dataset.theme==='dark'?'light':'dark');
$('#preferencesBtn').onclick=openPreferences;
$('#helpBtn').onclick=()=>$('#helpDialog').showModal();
for(const button of document.querySelectorAll('[data-close-dialog]'))button.onclick=()=>button.closest('dialog').close();
for(const dialog of document.querySelectorAll('.app-dialog'))dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close()}});
for(const button of document.querySelectorAll('[data-theme-choice]'))button.onclick=()=>applyWorkspaceTheme(button.dataset.themeChoice);
for(const button of document.querySelectorAll('button[data-reading-mode]'))button.onclick=()=>applyReadingMode(button.dataset.readingMode);

// Warm the PDF engine before it is needed: in idle time on unmetered connections, and on any intent to open a file.
let pdfEngineWarm=null;
function warmPdfEngine(){
  pdfEngineWarm||=getPdfEngine().then(()=>fetch(pdfAssetBase+'build/pdf.worker.min.mjs',{priority:'low'})).catch(()=>{pdfEngineWarm=null});
}
{const net=navigator.connection;if(!(net&&(net.saveData||/2g/.test(net.effectiveType||''))))(window.requestIdleCallback||(fn=>setTimeout(fn,1500)))(warmPdfEngine,{timeout:5000})}
filePicker.addEventListener('click',warmPdfEngine);
filePicker.onchange=event=>{const files=Array.from(event.target.files||[]);event.target.value='';if(files.length)enqueueWorkspace(()=>openWorkspaceFiles(files))};
$('#leftFile').multiple=true; $('#rightFile').multiple=true;
for(const side of ['left','right']){
  $(`#${side}File`).onchange=event=>{const files=Array.from(event.target.files||[]);event.target.value='';if(files.length)enqueueWorkspace(()=>openWorkspaceFiles(files,{targetSide:activeWorkspaceTab()?.mode==='compare'||appState.layout==='dual'?side:null}))};
  // Pane drop handlers and the legacy history drawer enter the same serialized path.
  panes[side].loadFile=(file)=>enqueueWorkspace(()=>openWorkspaceFiles([file],{targetSide:activeWorkspaceTab()?.mode==='compare'||appState.layout==='dual'?side:null}));
}
$('#homeTab').onclick=()=>enqueueWorkspace(()=>showWorkspaceHome());
$('#newTabBtn').onclick=()=>filePicker.click();
document.addEventListener('click',event=>{
  const action=event.target.closest('[data-action]')?.dataset.action;
  if(action==='open')filePicker.click();
  if(action==='preferences')openPreferences();
  if(action==='help')$('#helpDialog').showModal();
  if(action==='pdf-images')openImageExport();
  if(action==='tabs')enqueueWorkspace(async()=>{const tab=workspace.tabs.at(-1);if(tab)await activateWorkspaceTab(tab.id);else toast('打开 PDF 后，可通过顶部标签随时切换文档。')});
  if(action==='compare')enqueueWorkspace(async()=>{const tab=createWorkspaceTab('compare');await activateWorkspaceTab(tab.id);toast('在左右两侧分别打开 PDF，开始对照阅读。')});
  const section=event.target.closest('[data-section]');if(section)enqueueWorkspace(()=>showWorkspaceHome(section.dataset.section));
  const close=event.target.closest('[data-close-tab]');if(close){event.stopPropagation();enqueueWorkspace(()=>closeWorkspaceTab(close.dataset.closeTab));return}
  const tab=event.target.closest('[data-tab-id]');if(tab)enqueueWorkspace(()=>activateWorkspaceTab(tab.dataset.tabId));
  const recent=event.target.closest('[data-recent-id]');if(recent)enqueueWorkspace(()=>openRecentDoc(recent.dataset.recentId));
  const star=event.target.closest('[data-star-id]');if(star){const id=star.dataset.starId;workspacePrefs.starred=workspacePrefs.starred.includes(id)?workspacePrefs.starred.filter(value=>value!==id):[...workspacePrefs.starred,id];safeWrite(PREF_KEY,workspacePrefs);paintRecentFiles()}
  const remove=event.target.closest('[data-remove-id]');if(remove)enqueueWorkspace(()=>removeRecentDoc(remove.dataset.removeId));
  const view=event.target.closest('[data-view-mode]');if(view){workspacePrefs.fileView=view.dataset.viewMode;safeWrite(PREF_KEY,workspacePrefs);paintRecentFiles()}
});
$('#fileSearch').oninput=()=>{clearTimeout(homeRenderTimer);homeRenderTimer=setTimeout(paintRecentFiles,90)};
$('#fileSort').onchange=paintRecentFiles;
$('#tabList').addEventListener('auxclick',event=>{const tab=event.target.closest('[data-tab-id]');if(event.button===1&&tab){event.preventDefault();enqueueWorkspace(()=>closeWorkspaceTab(tab.dataset.tabId))}});
$('#tabList').addEventListener('keydown',event=>{
  const tabs=[$('#homeTab'),...$('#tabList').querySelectorAll('[role=tab].document-tab')];const current=tabs.indexOf(event.target);
  if(current<0)return;
  if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
    event.preventDefault();const index=event.key==='Home'?0:event.key==='End'?tabs.length-1:(current+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
    const tab=tabs[index];enqueueWorkspace(async()=>{if(index===0)await showWorkspaceHome();else await activateWorkspaceTab(tab.dataset.tabId);const fresh=index===0?$('#homeTab'):document.getElementById(tab.id);fresh?.focus({preventScroll:true})});
  }else if((event.key==='Enter'||event.key===' ')&&event.target.dataset.tabId){event.preventDefault();enqueueWorkspace(()=>activateWorkspaceTab(event.target.dataset.tabId))}
  else if(event.key==='Delete'&&event.target.dataset.tabId){event.preventDefault();enqueueWorkspace(()=>closeWorkspaceTab(event.target.dataset.tabId))}
});
$('#tabList').addEventListener('wheel',event=>{const list=event.currentTarget;if(list.scrollWidth>list.clientWidth&&Math.abs(event.deltaY)>Math.abs(event.deltaX)){event.preventDefault();list.scrollLeft+=event.deltaY;}},{passive:false});
// Show a tab's document in both panes. "Its document" is what is being read: the visible side in single view,
// otherwise the left one. Works again after switching to single view or swapping the other pane's file.
async function showTabInDual(id){
  const tab=workspace.tabs.find(item=>item.id===id);if(!tab)return;
  if(workspace.active!==id)await activateWorkspaceTab(id);
  const primarySide=appState.layout==='right'&&tab.sources.right?'right':tab.sources.left?'left':'right';
  const primary=tab.sources[primarySide];if(!primary)return;
  const otherSide=primarySide==='left'?'right':'left';
  // Both panes must be visible before loading, otherwise a hidden pane never paints its first screen.
  tab.mode='compare';tab.layout='dual';setLayout('dual',false);
  if(tab.sources[otherSide]?.docId!==primary.docId){
    if(panes[otherSide].file)await panes[otherSide].destroyDocument();
    tab.sources[otherSide]={file:primary.file,docId:primary.docId,view:null};
    await loadTabSource(tab,otherSide);
  }
  renderWorkspaceTabs();saveWorkspaceTabs();
}
// Swap the two panes of a dual tab: each open document moves with its page, scroll and zoom; nothing is re-parsed.
async function swapTabSides(id){
  const tab=workspace.tabs.find(item=>item.id===id);if(!tab?.sources.left||!tab.sources.right)return;
  if(workspace.active!==id)await activateWorkspaceTab(id);
  holdPaint();
  const left=capturePane(panes.left),right=capturePane(panes.right);
  [tab.sources.left,tab.sources.right]=[tab.sources.right,tab.sources.left];
  if(right)restorePane(panes.left,right);if(left)restorePane(panes.right,left);
  for(const side of ['left','right'])if(tab.sources[side]&&panes[side].file)tab.sources[side].view=viewOf(panes[side]);
  renderWorkspaceTabs();saveWorkspaceTabs();releasePaintHold();
}
// Duplicate a tab next to itself: same documents, layout, reading colours, page, scroll position and zoom.
async function duplicateTab(id){
  const source=workspace.tabs.find(item=>item.id===id);if(!source)return;
  if(workspace.active===id)for(const side of ['left','right'])if(source.sources[side]&&panes[side].file)source.sources[side].view=viewOf(panes[side]);
  const copy=createWorkspaceTab(source.mode);
  workspace.tabs.splice(workspace.tabs.indexOf(copy),1);workspace.tabs.splice(workspace.tabs.indexOf(source)+1,0,copy);
  copy.layout=workspace.active===id?appState.layout:source.layout;copy.readingMode=source.readingMode;
  for(const side of ['left','right']){const src=source.sources[side];if(src)copy.sources[side]={file:src.file,docId:src.docId,view:src.view?structuredClone(src.view):null}}
  await activateWorkspaceTab(copy.id);
  renderWorkspaceTabs();saveWorkspaceTabs();
}
function setupTabContextMenu(){
  const menu=document.createElement('div');menu.id='tabContextMenu';menu.className='tab-context-menu';menu.setAttribute('role','menu');menu.setAttribute('aria-label','标签页操作');menu.hidden=true;$('.app').append(menu);
  // Document tabs get the full menu; the home tab only what applies to it (no dual view, nothing to close on itself).
  const labels=[['dual','双栏显示文档','doc'],['swap','交换左右两栏','doc'],['duplicate','复制标签页面','doc'],['close','关闭标签','doc'],['others','关闭其他标签','doc'],['right','关闭右侧标签','doc'],['all','关闭全部标签','home'],['reopen','重新打开已关闭标签','both']];
  for(const [action,label,scope] of labels){const button=document.createElement('button');button.setAttribute('role','menuitem');button.dataset.tabCommand=action;button.dataset.scope=scope;button.textContent=label;menu.append(button);}
  let target=null;
  $('#tabList').addEventListener('contextmenu',event=>{
    const tab=event.target.closest('[data-tab-id],#homeTab');if(!tab)return;
    event.preventDefault();const home=tab.id==='homeTab';target=home?null:tab.dataset.tabId;
    const model=home?null:workspace.tabs.find(item=>item.id===target);
    for(const button of menu.querySelectorAll('[data-tab-command]'))button.hidden=!(button.dataset.scope==='both'||button.dataset.scope===(home?'home':'doc'));
    menu.querySelector('[data-tab-command="reopen"]').disabled=!workspace.closed.length;
    menu.querySelector('[data-tab-command="all"]').disabled=!workspace.tabs.length;
    menu.querySelector('[data-tab-command="dual"]').disabled=!model||!(model.sources.left||model.sources.right);
    // Dual view offers swapping sides; single left/right view offers showing the document in both panes.
    const isDual=!!model&&!!model.sources.left&&!!model.sources.right&&(workspace.active===model.id?appState.layout:model.layout)==='dual';
    if(!home){menu.querySelector('[data-tab-command="dual"]').hidden=isDual;menu.querySelector('[data-tab-command="swap"]').hidden=!isDual;}
    menu.querySelector('[data-tab-command="duplicate"]').disabled=!model||!(model.sources.left||model.sources.right);
    menu.hidden=false;
    const w=menu.offsetWidth,h=menu.offsetHeight;
    menu.style.left=`${Math.max(8,Math.min(event.clientX,innerWidth-w-8))}px`;menu.style.top=`${Math.max(8,Math.min(event.clientY,innerHeight-h-8))}px`;menu.querySelector('button:not([hidden]):not(:disabled)')?.focus();
  });
  menu.addEventListener('click',event=>{const command=event.target.closest('[data-tab-command]')?.dataset.tabCommand;if(!command)return;menu.hidden=true;const id=target;enqueueWorkspace(async()=>{
    if(command==='reopen'){await reopenClosedTab();return;}
    if(command==='all'){for(const tab of [...workspace.tabs])await closeWorkspaceTab(tab.id);return;}
    if(command==='dual'){await showTabInDual(id);return;}
    if(command==='duplicate'){await duplicateTab(id);return;}
    if(command==='swap'){await swapTabSides(id);return;}
    if(command==='close'){await closeWorkspaceTab(id);return;}
    const index=workspace.tabs.findIndex(tab=>tab.id===id);if(index<0)return;
    const ids=workspace.tabs.filter((tab,i)=>command==='others'?tab.id!==id:i>index).map(tab=>tab.id);
    if(ids.includes(workspace.active))await activateWorkspaceTab(id);
    for(const closeId of ids)await closeWorkspaceTab(closeId);
  });});
  document.addEventListener('pointerdown',event=>{if(!event.target.closest('#tabContextMenu'))menu.hidden=true});
  menu.addEventListener('keydown',event=>{if(event.key==='Escape'){menu.hidden=true;document.getElementById(`tab-${target}`)?.focus();}if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();const buttons=[...menu.querySelectorAll('button:not(:disabled)')],i=buttons.indexOf(document.activeElement);buttons[(i+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();}});
}
setupTabContextMenu();
for(const select of document.querySelectorAll('select'))select._customControl=enhanceWorkspaceSelect(select);

let fileDragDepth=0;
const hasDraggedFiles=event=>Array.from(event.dataTransfer?.types||[]).includes('Files');
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
const TAB_EASE='cubic-bezier(.2,.8,.2,1)',TAB_MS=200,SLOT_HYSTERESIS=14,TAB_SWAP_SLACK=4;
// File drags target the real UI: over the tab strip a Chrome-style placeholder tab marks where new tabs land;
// over the reader the left or right PDF pane itself is outlined and receives the file.
// Slots are measured once without the placeholder, so inserting it can never move the boundary under the pointer.
const fileDrag={slots:null,index:null,frame:0,point:null,count:1};
function measureTabSlots(){
  const list=$('#tabList'),origin=list.getBoundingClientRect().left-list.scrollLeft;
  return [...list.querySelectorAll('.document-tab')].map(tab=>{const r=tab.getBoundingClientRect();return r.left-origin+r.width/2});
}
function tabSlotAt(x){
  const list=$('#tabList');fileDrag.slots||=measureTabSlots();
  const cx=x-(list.getBoundingClientRect().left-list.scrollLeft),slots=fileDrag.slots,prev=fileDrag.index;
  let index=slots.findIndex(mid=>cx<mid);if(index<0)index=slots.length;
  if(prev!==null&&index!==prev&&prev<=slots.length){const edge=index>prev?slots[index-1]:slots[index];if(Math.abs(cx-edge)<SLOT_HYSTERESIS)index=prev}
  return index;
}
function fileDropTarget(x,y){
  const header=$('.window-bar').getBoundingClientRect();
  const reader=document.body.dataset.view==='reader'&&activeWorkspaceTab();
  if(!reader||y<=header.bottom)return {zone:'tab',x,inStrip:y<=header.bottom};
  // The target outline hugs the reading area (viewer) itself. Dual: whichever pane holds the pointer (panes stack on
  // portrait phones). Single: the visible viewer split into the half that opens left or right.
  let left,right,side;
  if(appState.layout==='dual'){
    left=$('#leftViewer').getBoundingClientRect();right=$('#rightViewer').getBoundingClientRect();
    const inside=r=>x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom,dist=r=>Math.hypot(Math.max(r.left-x,0,x-r.right),Math.max(r.top-y,0,y-r.bottom));
    side=inside(left)?'left':inside(right)?'right':dist(left)<=dist(right)?'left':'right';
  }else{
    // Single view has one target: the visible document, replaced in place.
    side=appState.layout==='right'?'right':'left';
    const v=$(side==='right'?'#rightViewer':'#leftViewer').getBoundingClientRect();
    return {zone:side,inPlace:true,rect:{left:v.left,top:v.top,width:v.width,height:v.height}};
  }
  const rect=side==='left'?left:right;
  return {zone:side,rect:{left:rect.left,top:rect.top,width:rect.width,height:rect.height}};
}
// FLIP: record where tabs are, mutate the strip, then glide every tab from its old spot to its new one.
function flipTabStrip(mutate,{enter=null,skip=null}={}){
  const list=$('#tabList'),still=reducedMotion.matches;
  const before=still?null:new Map([...list.children].map(node=>[node,node.getBoundingClientRect().left]));
  if(before)for(const node of before.keys())for(const anim of node.getAnimations())if(anim.id==='tab-flip')anim.cancel();
  mutate();
  if(still)return;
  // An entering placeholder grows from zero width, so layout itself slides its neighbours — no extra transform.
  if(enter){enter.animate([{maxWidth:'0px',minWidth:'0px',paddingLeft:'0px',paddingRight:'0px',opacity:0},{maxWidth:'241px',opacity:1}],{duration:TAB_MS,easing:TAB_EASE,id:'tab-flip'});return}
  for(const node of list.children){
    if(node===skip||!before.has(node))continue;
    const dx=before.get(node)-node.getBoundingClientRect().left;
    if(Math.abs(dx)>.5)node.animate([{transform:`translateX(${dx}px)`},{transform:'none'}],{duration:TAB_MS,easing:TAB_EASE,id:'tab-flip'});
  }
}
// One reordering rule for every tab-strip drag — moving a tab or dropping files: the moving item changes slot
// once its leading edge passes a neighbour's midpoint, so neighbours make room at half overlap. Positions come from
// offsetLeft, which ignores in-flight transforms, so a resting pointer never swaps back and forth.
function slideTabSlot(node,left,width,{skip=null}={}){
  let moved=true,swapped=false;
  while(moved){
    moved=false;
    const next=node.nextElementSibling?.classList.contains('document-tab')?node.nextElementSibling:null;
    const prev=node.previousElementSibling?.classList.contains('document-tab')?node.previousElementSibling:null;
    if(next&&left+width>next.offsetLeft+next.offsetWidth/2+TAB_SWAP_SLACK){flipTabStrip(()=>next.after(node),{skip});moved=swapped=true}
    else if(prev&&left<prev.offsetLeft+prev.offsetWidth/2-TAB_SWAP_SLACK){flipTabStrip(()=>prev.before(node),{skip});moved=swapped=true}
  }
  return swapped;
}
function placeTabGhost(target,count){
  const list=$('#tabList');let ghost=$('#tabDropGhost');
  if(!ghost){ghost=document.createElement('div');ghost.id='tabDropGhost';ghost.className='workspace-tab drop-ghost';ghost.setAttribute('aria-hidden','true');ghost.innerHTML=icon('plus')+'<span></span>'}
  const label=count>1?`${count} 个新标签`:'新标签';if(ghost.lastChild.textContent!==label)ghost.lastChild.textContent=label;
  if(ghost.parentNode!==list){
    // First appearance: open the slot under the pointer (or at the end when the pointer is below the strip).
    fileDrag.index=null;
    const index=target.inStrip?tabSlotAt(target.x):list.querySelectorAll('.document-tab').length;
    flipTabStrip(()=>list.insertBefore(ghost,[...list.querySelectorAll('.document-tab')][index]||null),{enter:ghost});
  }else if(target.inStrip){
    // Same rule as moving a tab: a tab-width placeholder centred on the pointer.
    const width=list.querySelector('.document-tab:not(.drop-ghost)')?.offsetWidth||ghost.offsetWidth;
    slideTabSlot(ghost,tabContentX(target.x)-width/2,width);
  }
  fileDrag.index=[...list.children].filter(node=>node===ghost||node.classList.contains('document-tab')).indexOf(ghost);
}
function removeTabGhost(){const ghost=$('#tabDropGhost');if(ghost)flipTabStrip(()=>ghost.remove());fileDrag.index=null}
function clearFileDropHints(){$('#paneDropHint').hidden=true;removeTabGhost();fileDrag.slots=null;cancelAnimationFrame(fileDrag.frame);fileDrag.frame=0}
function paintFileDrop(){
  fileDrag.frame=0;if(!fileDrag.point)return;
  const target=fileDropTarget(fileDrag.point.x,fileDrag.point.y),hint=$('#paneDropHint');
  if(target.zone==='tab'){hint.hidden=true;placeTabGhost(target,fileDrag.count);return}
  removeTabGhost();
  const label=target.inPlace?'在此打开':target.zone==='left'?'在左侧打开':'在右侧打开',b=hint.querySelector('b');if(b.textContent!==label)b.textContent=label;
  Object.assign(hint.style,{left:`${target.rect.left}px`,top:`${target.rect.top}px`,width:`${target.rect.width}px`,height:`${target.rect.height}px`});
  hint.hidden=false;
}
// dragover fires continuously even when the pointer rests; coalesce to one paint per frame and skip unchanged points.
function queueFileDrop(event){
  const p=fileDrag.point;if(p&&p.x===event.clientX&&p.y===event.clientY&&fileDrag.frame===0&&event.type==='dragover')return;
  fileDrag.point={x:event.clientX,y:event.clientY};fileDrag.count=event.dataTransfer.items?.length||fileDrag.count||1;
  if(!fileDrag.frame)fileDrag.frame=requestAnimationFrame(paintFileDrop);
}
function hideFileDrop(){fileDragDepth=0;fileDrag.point=null;clearFileDropHints()}
document.addEventListener('dragenter',event=>{if(!hasDraggedFiles(event))return;event.preventDefault();fileDragDepth++;warmPdfEngine();queueFileDrop(event)},true);
document.addEventListener('dragover',event=>{if(hasDraggedFiles(event)){event.preventDefault();event.dataTransfer.dropEffect='copy';queueFileDrop(event)}},true);
document.addEventListener('dragleave',event=>{if(!hasDraggedFiles(event))return;fileDragDepth=Math.max(0,fileDragDepth-1);if(!fileDragDepth){fileDrag.point=null;clearFileDropHints()}},true);
document.addEventListener('drop',event=>{
  if(!hasDraggedFiles(event))return;
  event.preventDefault();event.stopImmediatePropagation();
  // Land exactly where the placeholder is shown, not where a fresh hit-test would put it.
  const shown=$('#tabDropGhost')?{zone:'tab',index:fileDrag.index}:null;
  const target=shown||fileDropTarget(event.clientX,event.clientY);
  const files=Array.from(event.dataTransfer.files);
  fileDragDepth=0;fileDrag.point=null;$('#paneDropHint').hidden=true;$('#tabDropGhost')?.remove();fileDrag.index=null;fileDrag.slots=null;
  if(target.zone==='tab'){
    enqueueWorkspace(()=>openWorkspaceFiles(files,{insertAt:target.index??null}));
    return;
  }
  enqueueWorkspace(async()=>{
    await openWorkspaceFiles(files.slice(0,1),{targetSide:target.zone,forceSide:true,inPlace:!!target.inPlace});
    if(files.length>1)await openWorkspaceFiles(files.slice(1));
  });
},true);
window.addEventListener('blur',hideFileDrop);
// ── Tab reordering · Chrome model ──────────────────────────────────────────
// The grabbed tab follows the pointer; once its leading edge passes a neighbour's midpoint the DOM order swaps and the
// neighbour glides into the freed slot (same FLIP motion as the file placeholder). Layout positions come from
// offsetLeft, which ignores in-flight transforms, so a resting pointer can never cause back-and-forth swaps.
const tabDrag={id:null,node:null,pointer:null,type:'',startX:0,grab:0,x:0,active:false,frame:0,holdTimer:0,justDragged:false};
const tabContentX=clientX=>{const list=$('#tabList'),r=list.getBoundingClientRect();return clientX-r.left-list.clientLeft+list.scrollLeft};
// Activation re-renders the strip, so the grabbed tab is always re-resolved by id and the model order follows the DOM.
function dragNode(){
  if(tabDrag.node?.isConnected)return tabDrag.node;
  tabDrag.node=tabDrag.id?document.getElementById(`tab-${tabDrag.id}`):null;
  if(tabDrag.node&&tabDrag.active)tabDrag.node.classList.add('dragging');
  return tabDrag.node;
}
function syncTabOrderFromStrip(){
  const order=[...$('#tabList').querySelectorAll('.document-tab')].map(n=>n.dataset.tabId);
  workspace.tabs.sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id));
}
// Chrome: pressing a background tab selects it immediately, before any drag.
function selectPressedTab(id){if(workspace.active!==id)enqueueWorkspace(()=>activateWorkspaceTab(id))}
tabDragHook=()=>{if(tabDrag.active&&!tabDrag.frame)tabDrag.frame=requestAnimationFrame(layoutTabDrag)};
function beginTabDrag(){
  const node=dragNode();if(!node)return endTabDrag(false);
  tabDrag.active=true;tabDrag.grab=tabContentX(tabDrag.startX)-node.offsetLeft;
  node.classList.add('dragging');document.body.classList.add('tab-dragging');
  for(const anim of node.getAnimations())anim.cancel();
}
function layoutTabDrag(){
  tabDrag.frame=0;if(!tabDrag.active)return;
  const node=dragNode(),list=$('#tabList');if(!node)return endTabDrag(false);
  const tabs=[...list.querySelectorAll('.document-tab')],home=$('#homeTab'),last=tabs.at(-1);
  const min=home.offsetLeft+home.offsetWidth,max=last.offsetLeft+last.offsetWidth-node.offsetWidth;
  const left=clamp(tabContentX(tabDrag.x)-tabDrag.grab,min,Math.max(min,max));
  if(slideTabSlot(node,left,node.offsetWidth,{skip:node}))syncTabOrderFromStrip();
  node.style.transform=`translateX(${left-node.offsetLeft}px)`;
  const r=list.getBoundingClientRect(),edge=tabDrag.x<r.left+28?-1:tabDrag.x>r.right-28?1:0;
  if(edge&&list.scrollWidth>list.clientWidth){list.scrollLeft+=edge*8;tabDrag.frame=requestAnimationFrame(layoutTabDrag)}
}
function endTabDrag(commit=true){
  clearTimeout(tabDrag.holdTimer);cancelAnimationFrame(tabDrag.frame);tabDrag.frame=0;
  const wasActive=tabDrag.active,node=wasActive?dragNode():null;
  Object.assign(tabDrag,{id:null,node:null,pointer:null,active:false});
  document.body.classList.remove('tab-dragging');
  if(!wasActive)return;
  tabDrag.justDragged=true;setTimeout(()=>tabDrag.justDragged=false,0);
  if(!node)return;
  const from=node.style.transform;node.style.transform='';
  const settle=()=>{node.classList.remove('dragging');if(commit){syncTabOrderFromStrip();saveWorkspaceTabs()}};
  if(from&&from!=='translateX(0px)'&&!reducedMotion.matches)node.animate([{transform:from},{transform:'none'}],{duration:TAB_MS,easing:TAB_EASE}).finished.then(settle,settle);
  else settle();
}
$('#tabList').addEventListener('pointerdown',event=>{
  const node=event.target.closest('.document-tab');
  if(!node||event.button!==0||event.target.closest('.tab-close')||tabDrag.id)return;
  Object.assign(tabDrag,{id:node.dataset.tabId,node,pointer:event.pointerId,type:event.pointerType,startX:event.clientX,x:event.clientX,active:false});
  const id=node.dataset.tabId;
  if(event.pointerType==='touch'){
    // Touch: a swipe still scrolls the strip; holding selects the tab and picks it up.
    tabDrag.holdTimer=setTimeout(()=>{if(tabDrag.id===id){selectPressedTab(id);beginTabDrag();navigator.vibrate?.(8)}},320);
  }else selectPressedTab(id);
});
document.addEventListener('pointermove',event=>{
  if(!tabDrag.id||event.pointerId!==tabDrag.pointer)return;
  tabDrag.x=event.clientX;
  if(!tabDrag.active){
    if(Math.abs(event.clientX-tabDrag.startX)<6)return;
    if(tabDrag.type==='touch'){clearTimeout(tabDrag.holdTimer);Object.assign(tabDrag,{id:null,node:null,pointer:null});return}
    beginTabDrag();
  }
  if(!tabDrag.frame)tabDrag.frame=requestAnimationFrame(layoutTabDrag);
});
document.addEventListener('pointerup',event=>{if(event.pointerId===tabDrag.pointer)endTabDrag(true)});
document.addEventListener('pointercancel',event=>{if(event.pointerId===tabDrag.pointer)endTabDrag(true)});
$('#tabList').addEventListener('touchmove',event=>{if(tabDrag.active)event.preventDefault()},{passive:false});
$('#tabList').addEventListener('click',event=>{if(tabDrag.justDragged){event.stopImmediatePropagation();event.preventDefault()}},true);
$('#tabList').addEventListener('dragstart',event=>{if(event.target.closest?.('.document-tab'))event.preventDefault()});
window.addEventListener('blur',()=>endTabDrag(true));

document.addEventListener('keydown',event=>{
  if(document.querySelector('dialog[open]'))return;
  const editable=['INPUT','TEXTAREA','SELECT'].includes(event.target.tagName)||event.target.isContentEditable;
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='o'){event.preventDefault();event.stopImmediatePropagation();filePicker.click();return}
  if(event.altKey&&!event.ctrlKey&&!event.metaKey){
    if(event.shiftKey&&event.key.toLowerCase()==='t'){event.preventDefault();enqueueWorkspace(reopenClosedTab);return;}
    if(event.key.toLowerCase()==='t'){event.preventDefault();enqueueWorkspace(()=>showWorkspaceHome('recent'));return}
    if(event.key.toLowerCase()==='w'&&workspace.active){event.preventDefault();enqueueWorkspace(()=>closeWorkspaceTab(workspace.active));return}
    if(['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();const ids=[null,...workspace.tabs.map(tab=>tab.id)],index=ids.indexOf(workspace.active),next=ids[(index+(event.key==='ArrowRight'?1:-1)+ids.length)%ids.length];enqueueWorkspace(()=>next?activateWorkspaceTab(next):showWorkspaceHome());return}
  }
  if(!workspace.active){
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){event.preventDefault();event.stopImmediatePropagation();$('#fileSearch').focus();return}
    if(!editable&&event.key==='/'){event.preventDefault();$('#fileSearch').focus();return}
    if(!editable&&['PageDown','PageUp','f','F',' '].includes(event.key)){event.stopImmediatePropagation();return}
  }
  if(!editable&&event.key==='?'){event.preventDefault();$('#helpDialog').showModal()}
},true);

// Persist on backgrounding as well as closing: mobile browsers often skip beforeunload.
function persistWorkspaceViews(){
  const tab=activeWorkspaceTab();if(tab){for(const side of ['left','right'])if(tab.sources[side]&&panes[side].pdf){tab.sources[side].view=viewOf(panes[side]);panes[side].persistView()}}
  saveWorkspaceTabs();
}
window.addEventListener('pagehide',persistWorkspaceViews);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')persistWorkspaceViews()});
// Restore the selected tab and tab order. Only the foreground PDF is parsed at startup.
{const boot=document.documentElement,endBoot=()=>boot.classList.remove('restoring');setTimeout(endBoot,4000);if(boot.classList.contains('restoring'))warmPdfEngine();
enqueueWorkspace(async()=>{const saved=await restoreWorkspaceTabList();if(saved?.active&&workspace.tabs.some(tab=>tab.id===saved.active)){await activateWorkspaceTab(saved.active);endBoot()}else{endBoot();await showWorkspaceHome(['recent','all','starred'].includes(saved?.section)?saved.section:'recent')}})}
// ── Optical label alignment ────────────────────────────────────────────────
// Each icon+text label is measured where it is: its real baseline (snapped by the browser to whole pixels),
// the ink of its own text drawn with its resolved font at this screen's density, and the icon's centre.
// The text then shifts by the difference, rounded to device pixels. CJK centres on its ink; Latin on cap height.
const labelInkCache=new Map();
function labelInkCentre(font,text,dpr){
  const cjk=/[㐀-鿿豈-﫿]/.test(text),sample=cjk?text.replace(/\s+/g,'').slice(0,8):'HHH',key=`${font}|${dpr}|${sample}`;
  if(labelInkCache.has(key))return labelInkCache.get(key);
  const size=parseFloat(font.match(/(\d+(?:\.\d+)?)px/)?.[1]||'12'),W=Math.ceil(size*sample.length*1.4*dpr)+20,H=Math.ceil(size*3*dpr),base=Math.round(size*2*dpr);
  const canvas=document.createElement('canvas');canvas.width=W;canvas.height=H;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.font=font.replace(/\d+(?:\.\d+)?px/,m=>`${parseFloat(m)*dpr}px`);ctx.textBaseline='alphabetic';ctx.fillText(sample,4,base);
  const data=ctx.getImageData(0,0,W,H).data;let top=-1,bottom=-1;
  for(let y=0;y<H;y++){for(let x=0;x<W;x++)if(data[(y*W+x)*4+3]>96){if(top<0)top=y;bottom=y;break}}
  const centre=top<0?null:((top+bottom+1)/2-base)/dpr; // CSS px relative to the baseline (negative = above)
  labelInkCache.set(key,centre);return centre;
}
function alignLabels(labels){
  const dpr=window.devicePixelRatio||1,jobs=[];
  for(const label of labels){const host=label.parentElement,svg=host?.querySelector(':scope > svg');if(svg&&label.isConnected){label.style.translate='';jobs.push({label,svg})}}
  for(const job of jobs){
    const icon=job.svg.getBoundingClientRect();if(!icon.height||!job.label.getClientRects().length)continue;
    const mark=document.createElement('i');mark.className='label-mark';mark.style.cssText='display:inline-block;width:0;height:0;vertical-align:baseline';job.label.append(mark);
    const baseline=mark.getBoundingClientRect().top;mark.remove();
    const ink=labelInkCentre(getComputedStyle(job.label).font,job.label.textContent,dpr);if(ink==null)continue;
    const shift=Math.round(((icon.top+icon.bottom)/2-(baseline+ink))*dpr)/dpr;
    job.shift=Math.abs(shift)<.5/dpr||Math.abs(shift)>6?0:shift;
  }
  for(const job of jobs)if(job.shift)job.label.style.translate=`0 ${job.shift}px`;
}
function alignAllLabels(){labelInkCache.clear();alignLabels(document.querySelectorAll('.has-label>.label-text'))}
const LABEL_HOSTS='button,[role=tab],.workspace-tab,a[href],label';
function markLabel(el){
  if(el.dataset.labelChecked)return;el.dataset.labelChecked='1';
  if(!el.querySelector(':scope > svg'))return;
  for(const node of [...el.childNodes]){
    if(node.nodeType===3&&node.textContent.trim()){const span=document.createElement('span');span.className='label-text';node.replaceWith(span);span.append(node)}
    else if(node.nodeType===1&&node.tagName==='SPAN'&&node.textContent.trim()&&!node.matches('.tab-close,.nav-count,.tiny-tag')&&!node.querySelector('svg'))node.classList.add('label-text');
  }
  if(el.querySelector(':scope > .label-text'))el.classList.add('has-label');
}
function markLabels(root=document){
  if(root.nodeType!==1&&root!==document)return;
  if(root!==document&&root.matches?.(LABEL_HOSTS))markLabel(root);
  for(const el of root.querySelectorAll(LABEL_HOSTS))markLabel(el);
}
{
  let pending=new Set(),frame=0;
  new MutationObserver(records=>{
    for(const r of records){
      // The measuring marker is ours; its insert/remove must not trigger another measurement.
      if([...r.addedNodes,...r.removedNodes].every(n=>n.classList?.contains('label-mark')))continue;
      if(r.type==='childList'){for(const n of r.addedNodes)if(n.nodeType===1)pending.add(n);const host=r.target.closest?.(LABEL_HOSTS);if(host){delete host.dataset.labelChecked;pending.add(host)}}
    }
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;const fresh=[];for(const n of pending)if(n.isConnected){markLabels(n);fresh.push(...(n.matches?.('.has-label')?n.querySelectorAll(':scope>.label-text'):[]),...n.querySelectorAll?.('.has-label>.label-text')||[])}pending.clear();alignLabels(fresh)});
  }).observe(document.body,{childList:true,subtree:true});
  markLabels();alignAllLabels();document.fonts?.ready?.then(alignAllLabels);
  // Panels hidden at start (reader toolbar, dialogs) are measured when a view change reveals them.
  let alignFrame=0;labelAlignHook=()=>{if(alignFrame)return;alignFrame=requestAnimationFrame(()=>requestAnimationFrame(()=>{alignFrame=0;alignAllLabels()}))};
  // Re-measure when the screen density changes (zoom, moving to another monitor) or the theme swaps fonts.
  const watchDensity=()=>matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change',()=>{alignAllLabels();watchDensity()},{once:true});watchDensity();
  addEventListener('resize',()=>{clearTimeout(alignLabels.timer);alignLabels.timer=setTimeout(alignAllLabels,200)});
}
