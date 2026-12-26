import {legalPages,legalRoute} from './legal/routes.js';

const route=legalRoute(window.location.pathname);
if(route){
  document.title=legalPages[route]+' — Фрактум Библиотека';
  const {renderPublicLegal}=await import('./legal/PublicLegal.js');
  renderPublicLegal(document.getElementById('app'),route,globalThis.__FRAKTUM_CONFIG__?.legal);
}else{
  await Promise.all([import('./app.js'),import('./call-experience.js')]);
}
