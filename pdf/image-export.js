const imageExport={sources:new Map(),file:null,pdf:null,task:null,renderTask:null,token:0,running:false,cancelled:false,folder:null};
function initImageExport(){
  const dialog=document.createElement('dialog');dialog.id='imageExportDialog';dialog.className='app-dialog export-dialog';dialog.setAttribute('aria-labelledby','imageExportTitle');
  dialog.innerHTML=`<div class="dialog-heading"><div><span class="eyebrow">PDF TO IMAGES</span><h2 id="imageExportTitle">PDF 转图片</h2></div><button id="closeImageExport" aria-label="关闭 PDF 转图片">${icon('close')}</button></div><div class="export-scroll"><section class="preference-group"><div class="export-section-heading"><h3>选择文档</h3><button id="browseExportPdf" class="text-button">${icon('folder')}选择其他 PDF</button></div><select id="imageExportSource" aria-label="要转换的 PDF"></select><input id="exportPdfFile" type="file" accept="application/pdf,.pdf" hidden><p id="imageExportInfo" class="export-file-info">选择一份 PDF，开始逐页转换。</p></section><section class="preference-group"><h3>转换设置</h3><label class="export-field"><span>页码范围 <small>留空表示全部页面</small></span><textarea id="imageExportRange" rows="5" spellcheck="false" placeholder="3-21&#10;22-39&#10;40-51,53-59" aria-label="转换页码范围" aria-describedby="imageExportRangeHint"></textarea><small id="imageExportRangeHint"></small></label><div class="export-settings-grid"><label class="export-field"><span>清晰度</span><select id="imageExportDpi" aria-label="图片清晰度"><option value="150">150 DPI · 标准</option><option value="300" selected>300 DPI · 高清</option><option value="450">450 DPI · 超清</option><option value="600">600 DPI · 印刷级</option></select></label><label class="export-field"><span>图片格式</span><select id="imageExportFormat" aria-label="图片格式"><option value="png">PNG · 无损</option><option value="jpeg">JPG · 高质量</option></select></label></div><label class="export-field"><span>文件名前缀</span><input id="imageExportPrefix" type="text" placeholder="自动使用 PDF 文件名" aria-label="导出文件名前缀"><small id="imageExportNamePreview">每张图片都会自动添加原文档页码。</small></label><p id="imageExportDimensions" class="export-dimensions"></p></section><section class="preference-group"><h3>保存位置</h3><div class="theme-options export-target-options"><button id="exportToFolder" aria-pressed="true">${icon('folder')}指定文件夹</button><button id="exportToZip" aria-pressed="false">${icon('download')}ZIP 下载</button></div><button id="chooseExportFolder" class="export-folder-picker">${icon('folder')}<span id="exportFolderName">选择保存文件夹</span>${icon('arrow')}</button><div id="imageFolderOrganization" class="export-field"><span id="imageFolderOrganizationLabel">文件夹组织</span><select id="imageFolderMode" aria-label="文件夹组织" aria-describedby="imageFolderPreview"><option value="combined">全部保存到同一个文件夹</option><option value="lines">每行一个文件夹</option></select><small id="imageFolderPreview" class="export-folder-preview"></small></div><p id="imageExportTargetHint" class="export-target-hint">将自动创建以 PDF 命名的子文件夹；重名图片会保留现有文件。</p></section></div><div id="imageExportProgress" class="export-progress" hidden><div><strong id="imageExportProgressText">准备转换…</strong><span id="imageExportPercent">0%</span></div><div class="export-progress-track"><i id="imageExportProgressBar"></i></div></div><div class="export-footer"><p id="imageExportStatus" role="status" aria-live="polite">原始颜色导出 · 本地处理</p><button id="cancelImageExport" class="secondary-button" hidden>取消转换</button><button id="startImageExport" class="primary-button" disabled>开始转换</button></div>`;
  document.body.append(dialog);
  $('#closeImageExport').onclick=()=>{if(imageExport.running){imageExport.cancelled=true;imageExport.renderTask?.cancel();return;}dialog.close();};
  dialog.addEventListener('cancel',event=>{if(imageExport.running){event.preventDefault();imageExport.cancelled=true;imageExport.renderTask?.cancel();}});
  dialog.addEventListener('close',()=>{++imageExport.token;imageExport.task?.destroy();imageExport.task=null;imageExport.pdf=null;imageExport.file=null;});
  $('#browseExportPdf').onclick=()=>$('#exportPdfFile').click();
  $('#exportPdfFile').onchange=event=>{const file=event.target.files?.[0];event.target.value='';if(!file)return;const key=`external-${Date.now()}`;imageExport.sources.set(key,{file,name:file.name});const option=new Option(file.name,key);$('#imageExportSource').append(option);$('#imageExportSource').value=key;$('#imageExportSource')._customControl?.paint();loadImageExportSource(key);};
  $('#imageExportSource').onchange=()=>loadImageExportSource($('#imageExportSource').value);
  for(const id of ['imageExportRange','imageExportDpi','imageExportFormat','imageExportPrefix','imageFolderMode'])$(`#${id}`).addEventListener(id.includes('Range')||id.includes('Prefix')?'input':'change',updateImageExportDetails);
  $('#exportToFolder').onclick=()=>setImageExportTarget('folder');$('#exportToZip').onclick=()=>setImageExportTarget('zip');
  $('#chooseExportFolder').onclick=chooseImageExportFolder;
  $('#startImageExport').onclick=runImageExport;$('#cancelImageExport').onclick=()=>{imageExport.cancelled=true;imageExport.renderTask?.cancel();};
}
async function openImageExport(){
  if($('#imageExportDialog').open)return;
  imageExport.sources.clear();imageExport.pdf=null;imageExport.file=null;$('#imageExportRange').value='';$('#imageExportPrefix').value='';$('#imageExportProgress').hidden=true;$('#imageExportStatus').textContent='原始颜色导出 · 本地处理';$('#exportFolderName').textContent=imageExport.folder?.name||'选择 Downloads 或其他文件夹';
  const active=activeWorkspaceTab();
  for(const tab of [active,...workspace.tabs].filter(Boolean))for(const side of ['left','right']){const source=tab.sources[side];if(source?.file&&!imageExport.sources.has(source.docId))imageExport.sources.set(source.docId,{...source,name:source.file.name});}
  for(const record of await dbGetDocs().catch(()=>[]))if(record.blob&&!imageExport.sources.has(record.id))imageExport.sources.set(record.id,{record,name:record.name});
  const select=$('#imageExportSource');select.replaceChildren();for(const [id,source]of imageExport.sources)select.append(new Option(source.name,id));if(!select.options.length)select.append(new Option('先选择一份 PDF',''));
  select._customControl?.paint();await restoreExportFolder();setImageExportTarget(typeof window.showDirectoryPicker==='function'?'folder':'zip');$('#imageExportDialog').showModal();
  if(select.value)await loadImageExportSource(select.value);else updateImageExportDetails();
}
// The chosen folder survives reloads: its handle lives in a tiny database of its own (the document store is untouched).
// Browsers ask once more for write permission after a restart; that prompt appears when the export starts.
function exportFolderStore(mode,fn){return new Promise((resolve,reject)=>{const open=indexedDB.open('dualpdf-export-folder',1);open.onupgradeneeded=()=>open.result.createObjectStore('handles');open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,tx=db.transaction('handles',mode),req=fn(tx.objectStore('handles'));tx.oncomplete=()=>{db.close();resolve(req?.result)};tx.onerror=()=>{db.close();reject(tx.error)}}})}
const saveExportFolder=folder=>exportFolderStore('readwrite',store=>store.put(folder,'last')).catch(()=>{});
const loadExportFolder=()=>exportFolderStore('readonly',store=>store.get('last')).catch(()=>null);
async function restoreExportFolder(){
  if(imageExport.folder||typeof window.showDirectoryPicker!=='function')return;
  const folder=await loadExportFolder();if(!folder||imageExport.folder)return;
  imageExport.folder=folder;imageExport.folderIssue='';$('#chooseExportFolder').classList.remove('is-unavailable');$('#exportFolderName').textContent=folder.name;updateImageExportDetails();
}
function setImageExportTarget(mode){
  const supports=typeof window.showDirectoryPicker==='function';imageExport.target=mode==='folder'&&supports?'folder':'zip';
  $('#exportToFolder').disabled=!supports;$('#exportToFolder').setAttribute('aria-pressed',String(imageExport.target==='folder'));$('#exportToZip').setAttribute('aria-pressed',String(imageExport.target==='zip'));$('#chooseExportFolder').hidden=imageExport.target!=='folder';
  $('#imageFolderOrganization').hidden=imageExport.target!=='folder';
  $('#imageExportTargetHint').textContent=imageExport.target==='folder'?'建议在 Downloads 中新建普通文件夹后选择。若提示“包含系统文件”，请选择新建的子文件夹。同名图片会另存，保留已有文件。':supports?'兼容下载方式。直接保存图片请选择“指定文件夹”。':'此浏览器不能直接写入本地文件夹，可使用 Chrome 或 Edge 选择 Downloads 中的普通子文件夹。';updateImageExportDetails();
}
async function chooseImageExportFolder(){
  const status=$('#imageExportStatus'),picker=$('#chooseExportFolder');
  const name=imageFilePrefix(imageExport.file?.name||'PDF 图片');
  status.textContent=`请在 Downloads 中选择普通子文件夹，也可以新建“${name}”后选择。`;
  try{
    // Do not reuse a remembered sensitive directory from the old picker ID.
    const folder=await window.showDirectoryPicker({mode:'readwrite',startIn:imageExport.folder||'downloads'});
    imageExport.folder=folder;saveExportFolder(folder);imageExport.folderIssue='';picker.classList.remove('is-unavailable');
    $('#exportFolderName').textContent=folder.name;
    status.textContent=`已选择 ${folder.name}，请确认下方的文件夹组织方式。`;
  }catch(error){
    imageExport.folderIssue=error.name==='AbortError'?'未选择新目录。若浏览器提示包含系统文件，请在 Downloads 中新建普通子文件夹后重新选择。':'浏览器未允许写入此目录，请选择 Downloads 中的普通子文件夹并允许保存。';
    status.textContent=imageExport.folderIssue+(imageExport.folder?' 仍保留上次可用的目录。':'');
    if(!imageExport.folder)picker.classList.add('is-unavailable');
  }
  updateImageExportDetails();
}
async function requestImageFolderAccess(parent){
  if(parent.queryPermission){
    let permission=await parent.queryPermission({mode:'readwrite'});
    if(permission!=='granted')permission=await parent.requestPermission({mode:'readwrite'});
    if(permission!=='granted')throw new DOMException('请重新选择保存文件夹并允许写入。','NotAllowedError');
  }
}
async function imageExportDirectory(parent,name){
  // Reuse a selected folder when its name already matches the output.
  return parent.name===name?parent:parent.getDirectoryHandle(name,{create:true});
}
async function loadImageExportSource(id){
  const source=imageExport.sources.get(id);if(!source)return;const token=++imageExport.token;imageExport.pdf=null;$('#startImageExport').disabled=true;$('#imageExportInfo').textContent='正在读取 PDF…';await imageExport.task?.destroy();
  try{
    const file=source.file||new File([source.record.blob],source.record.name,{type:'application/pdf'});imageExport.file=file;await getPdfEngine();if(token!==imageExport.token)return;
    const task=pdfjsLib.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,cMapUrl:pdfAssetBase+'cmaps/',cMapPacked:true,standardFontDataUrl:pdfAssetBase+'standard_fonts/',wasmUrl:pdfAssetBase+'wasm/',iccUrl:pdfAssetBase+'iccs/'});imageExport.task=task;
    task.onPassword=async(update,reason)=>{const value=await requestPdfPassword(reason);if(value===null)task.destroy();else update(value);};
    const pdf=await task.promise;if(token!==imageExport.token){await task.destroy();return;}imageExport.pdf=pdf;$('#imageExportInfo').textContent=`${file.name} · ${pdf.numPages} 页 · ${formatBytes(file.size)}`;$('#imageExportPrefix').value=imageFilePrefix(file.name);updateImageExportDetails();
  }catch(error){if(token!==imageExport.token)return;$('#imageExportInfo').textContent='无法读取此 PDF，请重新选择。';$('#imageExportStatus').textContent=error.message||'文档加载失败';}
}
async function updateImageExportDetails(){
  const pdf=imageExport.pdf,button=$('#startImageExport');button.disabled=!pdf||imageExport.running||(imageExport.target==='folder'&&!imageExport.folder);
  if(pdf&&!imageExport.running&&imageExport.target==='folder'&&!imageExport.folder)$('#imageExportStatus').textContent=imageExport.folderIssue||'请先选择 Downloads 内的普通文件夹，也可以新建文件夹后选择。';
  const prefix=imageFilePrefix($('#imageExportPrefix').value||imageExport.file?.name),extension=$('#imageExportFormat').value==='png'?'png':'jpg';$('#imageExportNamePreview').textContent=`文件名示例：${prefix}_page-0001.${extension}`;
  const folderPreview=$('#imageFolderPreview');
  const rangeInput=$('#imageExportRange');
  const mode=imageExport.target==='folder'?$('#imageFolderMode').value:'combined';
  const pageCount=pdf?`共 ${pdf.numPages} 页。 `:'';
  $('#imageExportRangeHint').textContent=pageCount+(mode==='lines'
    ? '每行一个文件夹，行内用逗号分隔。空行忽略。'
    : '用逗号或换行分隔页码，统一导出。');
  folderPreview.textContent='';
  if(!pdf){$('#imageExportDimensions').textContent='';return;}

  const revision=imageExport.detailsRevision=(imageExport.detailsRevision||0)+1;
  try{
    const groups=planImageFolders(rangeInput.value,pdf.numPages,imageExport.file.name,mode);
    const count=groups.reduce((sum,group)=>sum+group.pages.length,0);
    button.textContent=`转换 ${count} 页`;
    rangeInput.setAttribute('aria-invalid','false');
    if(imageExport.target==='folder'){
      const parent=imageExport.folder?.name;
      const names=groups.map(({name})=>parent&&parent!==name?`${parent} / ${name}`:name);
      folderPreview.textContent=`共 ${groups.length} 个文件夹\n${names.join('\n')}`;
    }
    const page=await pdf.getPage(groups[0].pages[0]);
    if(imageExport.pdf!==pdf||revision!==imageExport.detailsRevision)return;
    const dpi=Number($('#imageExportDpi').value);
    const viewport=page.getViewport({scale:dpi/72});
    $('#imageExportDimensions').textContent=`首张约 ${Math.ceil(viewport.width-1e-6)} × ${Math.ceil(viewport.height-1e-6)} 像素 · ${dpi} DPI`;
  }catch(error){
    if(imageExport.pdf!==pdf||revision!==imageExport.detailsRevision)return;
    button.disabled=true;
    button.textContent='开始转换';
    $('#imageExportDimensions').textContent=error.message;
    rangeInput.setAttribute('aria-invalid','true');
  }
}
function setImageExportBusy(busy){
  imageExport.running=busy;$('#cancelImageExport').hidden=!busy;$('#startImageExport').hidden=busy;$('#closeImageExport').setAttribute('aria-label',busy?'取消转换':'关闭 PDF 转图片');
  for(const element of $('#imageExportDialog').querySelectorAll('.export-scroll input,.export-scroll textarea,.export-scroll select,.export-scroll button'))element.disabled=busy;
  if(!busy){$('#exportToFolder').disabled=typeof window.showDirectoryPicker!=='function';updateImageExportDetails();}
}
async function writeExportImage(directory,name,blob){
  const dot=name.lastIndexOf('.'),base=name.slice(0,dot),extension=name.slice(dot);let candidate=name,index=1;
  for(;;){try{await directory.getFileHandle(candidate);candidate=`${base}-${++index}${extension}`;}catch(error){if(error.name==='NotFoundError')break;throw error;}}
  const handle=await directory.getFileHandle(candidate,{create:true}),stream=await handle.createWritable();try{await stream.write(blob);await stream.close();}catch(error){await stream.abort().catch(()=>{});throw error;}
}
async function runImageExport(){
  const pdf=imageExport.pdf;
  if(!pdf||imageExport.running)return;
  const saveToFolder=imageExport.target==='folder';
  const parent=imageExport.folder;
  const mode=saveToFolder?$('#imageFolderMode').value:'combined';
  let groups;
  try{
    groups=planImageFolders($('#imageExportRange').value,pdf.numPages,imageExport.file.name,mode);
  }catch(error){
    $('#imageExportStatus').textContent=error.message;
    return;
  }
  const totalPages=groups.reduce((sum,group)=>sum+group.pages.length,0);
  const dpi=Number($('#imageExportDpi').value),format=$('#imageExportFormat').value,prefix=imageFilePrefix($('#imageExportPrefix').value||imageExport.file.name),extension=format==='png'?'png':'jpg';
  const records=[];let bytes=0,completed=0,foldersWritten=0,canvas;
  imageExport.cancelled=false;setImageExportBusy(true);$('#imageExportProgress').hidden=false;$('#imageExportProgressBar').style.width='0%';$('#imageExportPercent').textContent='0%';
  try{
    if(saveToFolder){
      if(!parent)throw new Error('请先选择保存文件夹。');
      await requestImageFolderAccess(parent);
    }
    const limit=matchMedia('(pointer: coarse)').matches?16_000_000:48_000_000;
    exportPages: for(const group of groups){
      let directory;
      for(const number of group.pages){
        if(imageExport.cancelled)break exportPages;$('#imageExportProgressText').textContent=`正在转换第 ${number} 页 · ${completed+1} / ${totalPages}`;
        const page=await pdf.getPage(number),viewport=page.getViewport({scale:dpi/72}),width=Math.ceil(viewport.width-1e-6),height=Math.ceil(viewport.height-1e-6);
        if(width*height>limit||width>16384||height>16384)throw new Error(`第 ${number} 页在此清晰度下尺寸过大，请降低 DPI 后重试。`);
        canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
        imageExport.renderTask=page.render({canvasContext:canvas.getContext('2d',{alpha:false}),viewport,background:'rgb(255,255,255)',intent:'print'});await imageExport.renderTask.promise;imageExport.renderTask=null;
        if(imageExport.cancelled)break exportPages;
        const blob=await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('图片编码失败，请降低清晰度重试。')),format==='png'?'image/png':'image/jpeg',.98));
        const name=`${prefix}_page-${String(number).padStart(Math.max(4,String(pdf.numPages).length),'0')}.${extension}`;
        if(imageExport.cancelled)break exportPages;
        if(saveToFolder){
          const firstWrite=!directory;
          directory??=await imageExportDirectory(parent,group.name);
          if(imageExport.cancelled)break exportPages;
          await writeExportImage(directory,name,blob);
          if(firstWrite)foldersWritten++;
        }else{bytes+=blob.size;if(bytes>512*1024*1024)throw new Error('图片总量较大，请缩小页码范围，或改为保存到文件夹。');records.push({name,blob});}
        canvas.width=canvas.height=1;canvas=null;page.cleanup();completed++;const percent=Math.round(completed/totalPages*100);$('#imageExportProgressBar').style.width=`${percent}%`;$('#imageExportPercent').textContent=`${percent}%`;$('#imageExportStatus').textContent=`已转换 ${completed} / ${totalPages} 页`;await nextFrame();
      }
    }
    if(imageExport.cancelled){$('#imageExportStatus').textContent=saveToFolder?`已取消，已保存 ${completed} 页，其余页面未导出。`:'已取消，未生成压缩包。';return;}
    if(!saveToFolder){$('#imageExportProgressText').textContent='正在打包图片…';const zip=await buildImageZip(records);if(imageExport.cancelled){$('#imageExportStatus').textContent='已取消，未下载压缩包。';return;}const url=URL.createObjectURL(zip),link=document.createElement('a');link.href=url;link.download=`${prefix}_pages.zip`;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}
    $('#imageExportProgressText').textContent='转换完成';$('#imageExportStatus').textContent=saveToFolder?`已保存 ${completed} 张图片到 ${foldersWritten===1?groups[0].name:`${parent.name} 下的 ${foldersWritten} 个文件夹`}`:`已生成 ${completed} 张图片的 ZIP 下载`;
  }catch(error){
    if(!imageExport.cancelled&&imageExport.target==='folder'&&['NotAllowedError','SecurityError','NotFoundError','InvalidStateError'].includes(error.name)){
      imageExport.folder=null;imageExport.folderIssue='所选目录不可写入或权限已失效。请在 Downloads 中新建普通子文件夹，再选择该文件夹并允许保存。';
      $('#exportFolderName').textContent='重新选择保存文件夹';if(['NotFoundError','InvalidStateError'].includes(error.name))exportFolderStore('readwrite',store=>store.delete('last')).catch(()=>{});$('#chooseExportFolder').classList.add('is-unavailable');
    }
    $('#imageExportStatus').textContent=imageExport.cancelled?(saveToFolder?`已取消，已保存 ${completed} 页。`:'已取消，未生成压缩包。'):`${imageExport.folderIssue||error.message||'转换失败'}${completed&&saveToFolder?` 已保存 ${completed} 页。`:''}`;
  }
  finally{if(canvas)canvas.width=canvas.height=1;imageExport.renderTask=null;records.length=0;setImageExportBusy(false);}
}
