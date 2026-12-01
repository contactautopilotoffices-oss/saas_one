'use client';
import { useCallback,useState, type Dispatch, type SetStateAction } from 'react';

/** Session-only drafts expire after a day; successful saves clear the draft. */
export function useDraftState<T>(key:string,initial:T|(()=>T)):[T,Dispatch<SetStateAction<T>>,()=>void]{
 const storageKey=`recruitment-draft:${key}`;
 const read=()=>{
  try{const saved=JSON.parse(sessionStorage.getItem(storageKey)??'null');if(saved && Date.now()-saved.at<86400000)return saved.value;}catch{}
  return typeof initial==='function'?(initial as ()=>T)():initial;
 };
 const [state,setState]=useState<T>(read);
 const [loadedKey,setLoadedKey]=useState(storageKey);
 if(loadedKey!==storageKey){setLoadedKey(storageKey);setState(read());}
 const set:Dispatch<SetStateAction<T>>=useCallback(value=>setState(previous=>{
  const next=typeof value==='function'?(value as (p:T)=>T)(previous):value;
  try{sessionStorage.setItem(storageKey,JSON.stringify({at:Date.now(),value:next}));}catch{}
  return next;
 }),[storageKey]);
 const clear=useCallback(()=>{try{sessionStorage.removeItem(storageKey);}catch{}},[storageKey]);
 return [state,set,clear];
}
