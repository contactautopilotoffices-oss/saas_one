import { NextResponse } from 'next/server';
import { requireCandidateAccess,errorResponse } from '../_lib/auth';
const tables=['candidates','candidate_applications','candidate_positions','candidate_sheets','candidate_resume_files','recruitment_requisitions','recruitment_offers','recruitment_interviews','recruitment_scorecards'];
export async function GET(request:Request){
 const p=new URL(request.url).searchParams;const auth=await requireCandidateAccess(p.get('orgId'));if(auth.error)return auth.error;
 const table=p.get('table')??'',id=p.get('id');if(!tables.includes(table)||!id)return NextResponse.json({error:'Invalid record'},{status:400});
 try{
  const row=await auth.admin.from(table).select('*').eq('organization_id',auth.orgId).eq('id',id).maybeSingle();if(row.error)throw row.error;if(!row.data)return NextResponse.json({error:'Not found'},{status:404});
  const actor=row.data.updated_by??row.data.created_by??row.data.uploaded_by??row.data.raised_by;
  const person=actor?await auth.admin.from('users').select('full_name').eq('id',actor).maybeSingle():null;
  return NextResponse.json({name:person?.data?.full_name??'System',at:row.data.updated_at??row.data.created_at},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return errorResponse(e,'Could not load change details');}
}
