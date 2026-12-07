export const reviewDraftScript=`<script>(()=>{try{
 const key='recruitment-draft:'+location.pathname, forms=[...document.forms];
 if(!forms.length){sessionStorage.removeItem(key);return;}
 const fields=forms.flatMap(f=>[...f.elements]).filter(e=>e.name && !['file','password','hidden','submit'].includes(e.type));
 const saved=JSON.parse(sessionStorage.getItem(key)||'null');
 if(saved && Date.now()-saved.at<86400000) fields.forEach((e,i)=>{const v=saved.values[i];if(v===undefined)return;if(['radio','checkbox'].includes(e.type))e.checked=v;else e.value=v;});
 const save=()=>sessionStorage.setItem(key,JSON.stringify({at:Date.now(),values:fields.map(e=>['radio','checkbox'].includes(e.type)?e.checked:e.value)}));
 forms.forEach(f=>{f.addEventListener('input',save);f.addEventListener('change',save);});
 }catch{}})();</script>`;
export const escapeReviewText = (s: unknown) => String(s ?? "").replace(/[&<>"]/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

export function reviewPage(title: string, body: string, portal = "Reviewer portal", includeDraftScript = true) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${escapeReviewText(title)}</title>
<link rel="stylesheet" href="/apply/assets/recruitment-forms.css"></head><body class="rf rf-review">
<header class="rf-bar"><span class="rf-brand">Recruitment</span><span>${escapeReviewText(portal)}</span></header>
<main class="rf-content"><div class="rf-stack">${body}</div></main>${includeDraftScript ? reviewDraftScript : ""}</body></html>`;
}

export function reviewNotice({ kind, title, message }: { kind: "error" | "success"; title: string; message: string }) {
  return reviewPage(title, `<section class="rf-card rf-hero" role="${kind === "error" ? "alert" : "status"}"><h1>${escapeReviewText(title)}</h1><p>${escapeReviewText(message)}</p></section>`, "Reviewer portal", false);
}
