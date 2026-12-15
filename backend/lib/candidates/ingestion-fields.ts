import {cleanText,parseExperienceMonths,parseRupeesMonthly,parseNoticeDays,type Parsed} from './normalize';
import type {SheetField,SheetSplits} from './sheet-fields';
import type {CleanRow} from './parse-sheet';

export type AdditionalFields=Record<string,string|number|boolean|string[]|null>;
export function ingestionBirthDate(input:unknown):Parsed<string> {
  if(input===null||input===undefined||cleanText(input)===null)return {value:null};
  let iso:string|null=null;
  if(input instanceof Date&&Number.isFinite(+input))iso=input.toISOString().slice(0,10);
  else if(typeof input==='number'&&Number.isFinite(input)&&input>=1&&input<=100000)iso=new Date(Date.UTC(1899,11,30)+Math.floor(input)*86400000).toISOString().slice(0,10);
  else {const text=String(input).trim(),day=text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);if(day)iso=`${day[3]}-${day[2].padStart(2,'0')}-${day[1].padStart(2,'0')}`;else if(/^\d{4}-\d{2}-\d{2}$/.test(text))iso=text;}
  const date=iso?new Date(iso+'T00:00:00Z'):null;
  return date&&Number.isFinite(+date)&&date.toISOString().slice(0,10)===iso&&date.getUTCFullYear()>=1900&&date.getUTCFullYear()<=2100?{value:iso}:{value:null,issue:`Date of birth "${input}" needs a real date and four-digit year.`};
}
export function evidenceProfileFields(details:{field:string;value:string;evidence:string}[],source:string) {
  const customFields:AdditionalFields={},facts:{currentInhand?:number;expectedInhand?:number;noticePeriodDays?:number}={},notes:string[]=[];
  const text=source.replace(/\s+/g,' ');
  for(const item of details){
    const value=item.value.replace(/\s+/g,' ').trim(),evidence=item.evidence.replace(/\s+/g,' ').trim();
    if(!value||!evidence||!text.includes(evidence)||!evidence.toLowerCase().includes(value.toLowerCase()))continue;
    customFields[item.field]=value;
    if(/take[\s-]*home|in[\s-]*hand|\bnet\b/i.test(evidence)&&!ctcOrAnnual(evidence)){
      const salary=ingestionSalary(value,'Salary');
      if(!salary.issue&&salary.value!==null){if(/current/i.test(evidence))facts.currentInhand=salary.value;if(/expect/i.test(evidence))facts.expectedInhand=salary.value;}
    }
    if(/notice/i.test(evidence)){const notice=parseNoticeDays(value);if(!notice.issue&&notice.value!==null)facts.noticePeriodDays=notice.value;}
    if(/remark|feedback|notes?|comments?/i.test(item.field))notes.push(value);
  }
  return {customFields,...facts,notes};
}
const ctcOrAnnual=(text:string)=>/\bctc\b|\blpa\b|per annum|annually|per year|\d\s*lakh/i.test(text);
export function semanticAdditionalFields(fields:Record<string,unknown>|null|undefined):string {
  return Object.entries(fields??{}).filter(([key])=>!key.startsWith('Original:')&&/education|qualification|skill|certif|language|workpreference|jobchangereason|workschedule|preferredlocations/i.test(key))
    .map(([key,value])=>`${key}: ${Array.isArray(value)?value.join(', '):String(value??'')}`.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'').replace(/\b(?:\+?91[ -]?)?[6-9](?:[ -]?\d){9}\b/g,'')).join('\n').slice(0,6000);
}
export function preserveSourceFields(clean:CleanRow,raw:Record<string,string>) {
  clean.customFields={...clean.customFields,...Object.fromEntries(Object.entries(raw).filter(([,v])=>v).map(([k,v])=>[`Original: ${k}`,v]))};
  const notes=Object.entries(raw).filter(([k])=>/remark|feedback|notes?|comments?/i.test(k)).map(([,v])=>cleanText(v)??'').filter(Boolean);
  const existing=clean.remark??'';
  clean.remark=[existing,...notes.filter((v,i)=>!existing.includes(v)&&notes.indexOf(v)===i)].filter(Boolean).join('\n')||null;
}
export function uniqueHeaders(headers:unknown[]):string[] {
  const counts=new Map<string,number>();
  return headers.map((v,i)=>{const name=String(v??'').replace(/\s+/g,' ').trim()||`Column ${i+1}`,n=(counts.get(name)??0)+1;counts.set(name,n);return n===1?name:`${name} [${n}]`;});
}
export function collectMappedCells(fields:(SheetField|null)[],line:unknown[]) {
  const cells:Partial<Record<SheetField,unknown>>={},issues:string[]=[];
  fields.forEach((field,i)=>{
    if(!field||!cleanText(line[i]))return;
    const previous=cleanText(cells[field]),next=cleanText(line[i]);
    if(!previous)cells[field]=line[i];
    else if(previous!==next){
      if(field==='remark')cells[field]=`${previous}\n${next}`;
      else issues.push(`Conflicting columns for ${field}: "${previous}" / "${next}". Originals preserved; review before using.`);
    }
  });
  // Owner 2026-12-15: a Google Form with no separate email question collects only the respondent's address, which is
  // the candidate's own. With a separate email column, the form account email stays a detail (not the contact).
  if(!fields.includes('email')&&cleanText(cells.formAccountEmail))cells.email=cells.formAccountEmail;
  return {cells,issues};
}
export function ingestionExperience(value:unknown,label:string):Parsed<number> {
  const text=cleanText(value);
  if(text&&/^\d+\.\d+$/.test(text))return {value:null,issue:`${label} "${text}" may mean decimal years or years/months; confirm with HR.`};
  return parseExperienceMonths(value,label);
}
export function ingestionSalary(value:unknown,label:string):Parsed<number> {
  const text=cleanText(value);
  if(!text)return {value:null};
  if(/\b(?:ctc|lpa|lakhs?|lacs?|per annum|annually|per year)\b|\d\s*l\b/i.test(text))return {value:null,text,issue:`${label} "${text}" is annual/CTC pay, not confirmed monthly take-home. Original retained.`};
  if(/^\d+(?:\.\d+)?\s*k?\s*(?:-|–|_|to)\s*\d+(?:\.\d+)?\s*k?$/i.test(text))return {value:null,text,issue:`${label} "${text}" is a range; both bounds retained, no single amount assumed.`};
  const parsed=parseRupeesMonthly(value,label);
  if(parsed.value!==null&&(parsed.value<0||parsed.value>10_000_000))return {value:null,issue:`${label} "${text}" is outside the supported monthly salary range; review it.`};
  if(parsed.note?.includes('per year'))return {value:null,text,issue:`${label} "${text}" may be annual pay. Confirm the basis.`};
  return parsed;
}
export function ingestionDetails(cells:Partial<Record<SheetField,unknown>>):AdditionalFields {
  const result:AdditionalFields={};
  for(const key of ['formAccountEmail','applicationTimestamp','educationQualification','jobChangeReason','workSchedule','profileLinks','resumeLinks','preferredLocations','otherPosition','declaration'] as const){
    const value=cleanText(cells[key]);if(value)result[key]=value;
  }
  for(const field of ['currentInhand','expectedInhand'] as const) {
    const text=cleanText(cells[field]);if(!text)continue;
    const range=text.replace(/[,₹]/g,'').match(/^(\d+(?:\.\d+)?)\s*(k)?\s*(?:-|–|_|to)\s*(\d+(?:\.\d+)?)\s*(k)?$/i);
    if(range&&((range[2]||range[4])||(Number(range[1])>=1000&&Number(range[3])>=1000))){const factor=range[2]||range[4]?1000:1;result[`${field}Min`]=Number(range[1])*factor;result[`${field}Max`]=Number(range[3])*factor;}
    const annual=text.replace(/[,₹]/g,'').match(/^(\d+(?:\.\d+)?)\s*(?:lpa|lakhs?|lacs?)/i);
    if(annual)result[`${field}AnnualPay`]=Number(annual[1])*100000;
    const cap=text.match(/(?:up\s*to|max(?:imum)?|at most)\s*(\d+(?:\.\d+)?)\s*k\b/i);
    if(cap)result[`${field}Max`]=Number(cap[1])*1000;
    if(/negotiat|\bnego\b/i.test(text))result[`${field}Negotiable`]=true;
    result[`${field}Original`]=text;
  }
  for(const field of ['totalExp','relevantExp'] as const) if(/\+/.test(String(cells[field]??'')))result[`${field}AtLeast`]=true;
  return result;
}

/**
 * Owner 2026-12-15: cut split columns into their parts, as extra cells for collectMappedCells. The original cell stays
 * in the row's raw values. A part that is annual pay ("6.2 LPA") meant for a monthly take-home field goes to the
 * matching annual CTC field instead, so it is read, not flagged.
 */
export function splitColumns(headers:string[],fields:(SheetField|null)[],line:unknown[],splits?:SheetSplits) {
  if(!splits||!Object.keys(splits).length)return {fields,line};
  const outFields=[...fields],outLine=[...line];
  headers.forEach((header,c)=>{
    const split=splits[header];if(!split)return;
    outFields[c]=null;
    const text=cleanText(line[c]);if(!text)return;
    const at=split.separator?text.indexOf(split.separator):-1;
    const parts=at<0?[text,null]:[text.slice(0,at).trim()||null,text.slice(at+split.separator.length).trim()||null];
    split.fields.forEach((field,i)=>{
      const part=parts[i];if(!field||!part)return;
      const annual=(field==='currentInhand'||field==='expectedInhand')&&/lpa|lakh|lac\b|ctc|per annum|\d\s*l\b/i.test(part);
      outFields.push(annual?(field==='currentInhand'?'currentAnnualCtc':'expectedAnnualCtc'):field);outLine.push(part);
    });
  });
  return {fields:outFields,line:outLine};
}
