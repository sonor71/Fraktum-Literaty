import {performance} from 'node:perf_hooks';
import {createBackendFixture,createBrowserHarness,USER_ID,PROFILE,BACKEND_ORIGIN} from '../tests/e2e/browser-harness.js';

const harness=await createBrowserHarness();
const variants=[
  {words:10_000,pages:50},
  {words:50_000,pages:250},
  {words:60_000,pages:300},
  {words:100_000,pages:500},
  {words:200_000,pages:1000}
];
const verifyReload=process.argv.includes('--recovery');
const baseDate='2026-11-29T10:00:00Z';

function textOf(count,offset){
  const words=['солнце','камень','река','записка','берег','город','письмо','листва','туман','ветер'];
  return Array.from({length:count},(_,index)=>words[(index+offset)%words.length]).join(' ');
}

function manuscript(pages,words,title='Берег тишины'){
  return {id:crypto.randomUUID(),authorId:USER_ID,title,author:'Regression Author',
    kind:'Роман',creationType:'work',editorMode:'document',summary:'Рукопись для измерения рабочего процесса.',
    genres:['Фэнтези'],version:'1',publicationStatus:'draft',content:'',evaluationStatus:'closed',
    documentPages:Array.from({length:pages},(_,index)=>{
      const id=`sheet-${index+1}`;
      const lines=Array.from({length:4},(_,line)=>textOf(words/4,line+index));
      const plainText=lines.join('\n');
      const html=lines.map(text=>`<p>${text}</p>`).join('');
      const textDocument={version:1,doc:{type:'doc',content:lines.map(text=>({type:'paragraph',content:[{type:'text',text}]}))}};
      return {id,type:'content',chapter:{id:`chapter-${Math.floor(index/20)+1}`,title:`Глава ${Math.floor(index/20)+1}`,level:1},html,
        canvas:{background:{color:'#f7f1e5',image:'',fit:'cover'},textColor:'#191715',objects:[
          {id:`body-${id}`,type:'text',role:'body',x:72,y:72,w:616,h:936,z:1,flow:true,html,textDocument,plainText}
        ]}};
    })
  };
}

const round=value=>Math.round(value*10)/10;
const stats=values=>{
  const sorted=[...values].sort((a,b)=>a-b);
  return {median:round(sorted[Math.floor(sorted.length/2)]),max:round(sorted.at(-1))};
};
const frame=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
async function timed(operation){
  const start=performance.now();await operation();return performance.now()-start;
}

async function measure({words,pages}){
  const fixture=createBackendFixture({posts:false});
  const draft=manuscript(pages,words/pages);
  const publishedId=crypto.randomUUID();
  fixture.tables.lit_studio_drafts.push({id:draft.id,work_id:publishedId,author_id:USER_ID,revision:1,snapshot:draft,mutation_id:crypto.randomUUID()});
  fixture.tables.lit_works.push({id:publishedId,title:draft.title,author_id:USER_ID,status:'published',kind:'novel',genres:['Фэнтези'],created_at:baseDate});
  fixture.tables.lit_work_versions.push({id:crypto.randomUUID(),work_id:publishedId,version_no:1,plain_text:textOf(words,0),published_at:baseDate,
    content:{editorMode:'document',documentPages:draft.documentPages}});
  let context,readerContext;
  try{
    let page,errors;
    const opening=await timed(async()=>{
      ({page,context,errors}=await harness.scenario({after(){}},{fixture,path:'/#/create',viewport:{width:1440,height:1000}}));
      await page.locator('#freePageCanvas .ProseMirror').waitFor();
      await frame(page);
    });
    const selector=index=>page.locator(`.page-list-item[data-index="${index}"]`);
    const edits=[],switches=[],scrolls=[];
    let locallyProtected=true;
    const body=page.locator('#freePageCanvas .ProseMirror');
    for(const index of [pages-1,Math.floor(pages/2),1,pages-2,0]){
      switches.push(await timed(async()=>{await selector(index).click();await frame(page);}));
      await body.press('Control+End');
      edits.push(await timed(async()=>{await page.keyboard.insertText('а');await frame(page);}));
      locallyProtected&&=await page.evaluate(()=>document.querySelector('[data-studio-save-status]').textContent==='Черновик сохранён на этом устройстве');
      scrolls.push(await page.evaluate(async()=>{
        const pane=document.querySelector('.word-canvas'),start=performance.now();
        pane.scrollTop=pane.scrollTop>0?0:pane.scrollHeight;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        return performance.now()-start;
      }));
    }
    const fixtureAck=await timed(async()=>{
      await page.locator('[data-action="save-work"]').click();
      await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
    });
    const editorPages=await page.locator('#freePageCanvas').count();
    const durable=fixture.tables.lit_studio_drafts[0].snapshot.documentPages;
    const originalLast=draft.documentPages.at(-1).canvas.objects[0].plainText;
    const savedLast=durable.at(-1).canvas.objects[0].textDocument.doc.content.map(block=>block.content.map(text=>text.text).join('')).join('\n');
    if(durable.length!==pages||savedLast.length!==originalLast.length+1){
      throw new Error(`Saved manuscript differs: pages ${durable.length}/${pages}, last body chars ${savedLast.length}/${originalLast.length+1}, opening ${round(opening)} ms, input ${JSON.stringify(stats(edits))}, issues: ${errors.join(', ')}`);
    }
    const readerId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    fixture.tables.lit_profiles.push({...PROFILE,id:readerId,username:'benchmark-reader',account_role:'reader',author_verified:false});
    fixture.session={...fixture.session,user:{id:readerId}};
    const readerScenario=await harness.scenario({after(){}},{fixture,path:'/#/read',viewport:{width:1440,height:1000}});
    readerContext=readerScenario.context;
    const readerPage=readerScenario.page;
    await readerPage.locator(`[data-action="start-reading"][data-id="cloud:${publishedId}"]`).click();
    const reader=readerPage.locator('#readerText');
    await reader.locator('[data-reader-page="0"] > .page-composition').waitFor();
    const readerJump=await timed(async()=>{
      await reader.evaluate(element=>{element.style.scrollBehavior='auto';element.scrollTop=element.scrollHeight;});
      await reader.locator(`[data-reader-page="${pages-1}"] > .page-composition`).waitFor();
      await frame(readerPage);
    });
    const readerPages=await reader.locator('.page-composition').count();
    let offlineFixtureReload;
    if(verifyReload){
      const saveRoute=`${BACKEND_ORIGIN}/rest/v1/rpc/lit_save_studio_draft`;
      const suffix=' Восстановление рукописи.';
      const amendment=' Дополнение из журнала листов.';
      await context.route(saveRoute,route=>route.abort('internetdisconnected'));
      await body.press('Control+End');
      await page.keyboard.insertText(suffix);
      await page.waitForFunction(()=>Object.keys(localStorage).some(key=>key.startsWith('fraktum-studio:')&&
        JSON.parse(localStorage.getItem(key)).encoding==='deflate-1'));
      await page.keyboard.insertText(amendment);
      await page.waitForFunction(()=>Object.keys(localStorage).some(key=>key.startsWith('fraktum-studio:')&&key.endsWith(':pages')));
      await page.reload();
      await body.waitFor();
      if(!(await body.textContent()).includes(suffix+amendment))throw new Error('The compressed recovery entry and its page changes did not restore both edits');
      await context.unroute(saveRoute);
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
      const saved=fixture.tables.lit_studio_drafts[0].snapshot.documentPages[0].canvas.objects[0].html;
      if(!saved.includes(suffix+amendment))throw new Error('Server fixture did not receive both restored edits');
      offlineFixtureReload=true;
    }
    const journalBlocked=await page.evaluate(()=>Object.keys(localStorage).some(key=>key.startsWith('fraktum-studio:')));
    if(errors.some(message=>!/Failed to load resource/.test(message)))throw new Error(errors.join('\n'));
    return {words,pages,openMs:round(opening),inputMs:stats(edits),switchMs:stats(switches),scrollMs:stats(scrolls),
      fixtureAckMs:round(fixtureAck),readerJumpMs:round(readerJump),editorPages,readerPages,
      storedBytes:Buffer.byteLength(JSON.stringify(fixture.tables.lit_studio_drafts[0].snapshot)),locallyProtected,journalCleared:!journalBlocked,offlineFixtureReload};
  }finally{await readerContext?.close();await context?.close();}
}

try{
  for(const variant of (verifyReload?[variants[3]]:process.argv.includes('--huge')?[variants.at(-1)]:variants))console.log(JSON.stringify(await measure(variant)));
}finally{await harness.close();}
