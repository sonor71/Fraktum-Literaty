export function renderPageNotes(composition){
  composition.querySelector(':scope > .studio-page-notes')?.remove();
  const notes=[...composition.querySelectorAll('.canvas-text-content sup[data-studio-note]')];
  if(!notes.length)return;
  const list=document.createElement('ol');
  list.className='studio-page-notes';
  list.setAttribute('aria-label','Сноски на листе');
  for(const note of notes){
    const entry=document.createElement('li');
    entry.textContent=note.dataset.studioNote;
    list.appendChild(entry);
  }
  composition.appendChild(list);
}
