import {NextResponse} from 'next/server';
import {actorFor,errorResponse,readJson,requireCandidateAccess,rateLimited} from '../_lib/auth';
import {JoiningColumns,fileRows,importEmployeeMaster,joiningRows} from '@/backend/lib/candidates/integration-files';
import {requireAudit} from '@/backend/lib/candidates/audit';
import {WRITE_RATE_LIMIT} from '@/backend/lib/candidates/config';
import {rowsToCsv} from '@/frontend/components/candidates/export-csv';
export async function GET(request:Request){const p=new URL(request.url).searchParams;const a=await requireCandidateAccess(p.get('orgId'),'configure');if(a.error)return a.error;try{
 if(p.get('download')==='joining'){const rows=await joiningRows(a.admin,a.orgId);await requireAudit(a.admin,a.orgId,await actorFor(a.admin,a.user),{action:'export',entityType:'qandle_joining',after:{count:rows.length-1}});return new NextResponse('\uFEFF'+rowsToCsv(rows as (string|number|null)[][]),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="qandle-joining.csv"','Cache-Control':'no-store'}});}
 const [health,config]=await Promise.all([a.admin.from('recruitment_integration_health').select('system,checked_on,status,detail,alerted_at').eq('organization_id',a.orgId).order('checked_on',{ascending:false}).limit(40),a.admin.from('recruitment_integration_config').select('joining_columns').eq('organization_id',a.orgId).maybeSingle()]);if(health.error||config.error)throw health.error??config.error;return NextResponse.json({health:health.data,columns:config.data?.joining_columns??[]},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return errorResponse(e,'Could not load integrations');}}
export async function POST(request:Request){
 const declared=Number(request.headers.get('content-length'));if(declared>4*1024*1024+65536)return NextResponse.json({error:'Use a file smaller than 4 MB.'},{status:413});
 try{const f=await request.formData();const a=await requireCandidateAccess(f.get('orgId'),'configure');if(a.error)return a.error;const limit=rateLimited('write',a.user.id,WRITE_RATE_LIMIT);if(limit)return limit;const file=f.get('file');if(!(file instanceof File))return NextResponse.json({error:'Choose a CSV or Excel file.'},{status:400});const bytes=new Uint8Array(await file.arrayBuffer());
 if(f.get('kind')==='template'){const headers=fileRows(bytes)[0]?.map(String)??[];if(!headers.length||headers.length>100||new Set(headers).size!==headers.length)return NextResponse.json({error:'Use unique headings and at most 100 columns.'},{status:400});return NextResponse.json({headers});}
 const count=await importEmployeeMaster(a.admin,a.orgId,bytes);return NextResponse.json({count});
 }catch(e){return errorResponse(e,'Could not read the integration file');}
}
export async function PATCH(request:Request){const body=await readJson(request);if(body instanceof NextResponse)return body;const a=await requireCandidateAccess(body.orgId,'configure');if(a.error)return a.error;const limit=rateLimited('write',a.user.id,WRITE_RATE_LIMIT);if(limit)return limit;const parsed=JoiningColumns.safeParse(body.columns);if(!parsed.success)return NextResponse.json({error:'Map the Qandle template columns.'},{status:400});try{const r=await a.admin.from('recruitment_integration_config').upsert({organization_id:a.orgId,joining_columns:parsed.data},{onConflict:'organization_id'});if(r.error)throw r.error;return NextResponse.json({ok:true});}catch(e){return errorResponse(e,'Could not save the template');}}
