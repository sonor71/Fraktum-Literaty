export function setPageText(page,body,snapshot){
  Object.assign(body,snapshot);
  page.html=page.canvas.objects.filter(object=>object.type==='text').map(object=>object.html||'').join('');
}

export function materializePagination(page,body,pagination,snapshot){
  const [first,...rest]=pagination.pages;
  setPageText(page,body,snapshot(first));
  page.overflowRatio=pagination.overflow[0];
  let flowId=page.flow?.id||crypto.randomUUID();
  if(rest.length)page.flow??={id:flowId,joinsParagraph:false};
  return [page,...rest.map((doc,index)=>{
    const id=crypto.randomUUID();
    const kind=pagination.breaks[index];
    if(kind==='explicit')flowId=crypto.randomUUID();
    const continued={...body,...snapshot(doc),id:`flow-${id}`};
    const {backgroundRecoveryKey,assetPath,storagePath,assetId,...background}=page.canvas.background;
    return {id,type:'content',overflowRatio:pagination.overflow[index+1],paper:page.paper,chapter:page.chapter,
      flow:{id:flowId,joinsParagraph:kind==='paragraph'},
      canvas:{background:{...background,image:''},textColor:page.canvas.textColor,objects:[continued]},html:continued.html};
  })];
}
