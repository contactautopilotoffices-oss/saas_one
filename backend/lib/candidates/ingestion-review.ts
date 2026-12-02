import {z} from 'zod';
import {CandidateActionError,validateInput} from './records';
import {cleanRow,type SheetRow} from './parse-sheet';
import {parseEmail,parsePhone} from './normalize';

export function applyIngestionCorrections(rows:SheetRow[],input:unknown) {
  if(input===undefined||input===null)return;
  const parsed=z.record(z.string().regex(/^\d+$/),z.unknown()).safeParse(input);
  if(!parsed.success||Object.keys(parsed.data).length>1000)throw new CandidateActionError(400,'Choose valid row corrections.');
  for(const [number,body] of Object.entries(parsed.data)) {
    const row=rows.find(r=>r.rowNumber===Number(number));if(!row)throw new CandidateActionError(400,'A corrected row is no longer present.');
    const fields=validateInput(body,false),email=parseEmail(fields.email),phone=parsePhone(fields.phone);
    if(!email.key&&!phone.key)throw new CandidateActionError(400,'A reviewed candidate needs a valid email or phone.');
    const initial=row.clean??cleanRow({fullName:fields.fullName,email:fields.email,phone:fields.phone}).clean!;
    row.clean={...initial,...fields,fullName:fields.fullName!,email:email.value,emailKey:email.key,phone:phone.value,phoneKey:phone.key,customFields:{...initial.customFields,...fields.customFields,'HR reviewed source row':true}};
    row.issues=row.issues.map(i=>i.startsWith('Fixed: ')?i:`Fixed: Reviewed by HR — ${i}`);
  }
}
