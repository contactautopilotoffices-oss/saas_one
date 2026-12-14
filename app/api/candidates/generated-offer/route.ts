import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { fillLetter, documentSchema, salaryRows } from '@/backend/lib/candidates/final-offer-document';
import { ctcSnapshot } from '@/backend/lib/candidates/ctc-calculator';
import { loadRecruitmentConfig } from '@/backend/lib/candidates/requisitions';
import { readFinalTemplate, printFinalLetter } from '@/backend/lib/candidates/final-offer-pdf';
import { canUseCandidate, candidateConsent } from '@/backend/lib/candidates/candidate-consent';
import { CandidateActionError } from '@/backend/lib/candidates/records';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { errorResponse, readJson, rateLimited, requireCandidateAccess, requirePositionResource, UUID } from '../_lib/auth';

export const runtime = 'nodejs';
export const maxDuration = 60;
const privateHeaders = { 'Cache-Control': 'private, no-store' };

async function handle(request: Request, save: boolean) {
    const params = new URL(request.url).searchParams;
    const id = params.get('offer');
    const auth = await requireCandidateAccess(params.get('orgId'), id ? 'hr' : 'configure');
    if (auth.error) return auth.error;
    const db = auth.admin, org = auth.orgId;
    try {
        if (id) {
            if (!UUID.test(id)) throw new CandidateActionError(404, 'Offer not found.');
            await requirePositionResource(auth, 'recruitment_offers', id);
        }
        if (save) {
            const limited = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
            if (limited) return limited;
        }
        const body = save ? await readJson(request) : {};
        if (body instanceof NextResponse) return body;
        const checked = save ? documentSchema.safeParse(body.document) : null;
        if (checked && !checked.success) throw new CandidateActionError(400, 'Check the letter fields and image sizes.');
        const document = checked?.data;
        if (!id) {
            if (document) {
                const { error } = await db.from('recruitment_final_letter_templates').upsert({ organization_id:org, document }, {onConflict:'organization_id'});
                if (error) throw error;
            }
            return NextResponse.json({document: document ?? await readFinalTemplate(db, org)}, {headers:privateHeaders});
        }
        const download = !save && params.get('pdf') === '1';
        const {data:offer,error} = await db.from('recruitment_offers').select('candidate_id,position_id,candidate_approval_id,joining_date,proposed_ctc,breakup,status,generated_offer_revision,generated_offer_document' + (download ? ',generated_offer_pdf' : ''))
            .eq('organization_id',org).eq('id',id).maybeSingle();
        if (error) throw error;
        const row = offer as unknown as { candidate_id:string; position_id:string; candidate_approval_id:string; joining_date:string; proposed_ctc:number; breakup:Record<string,number>; status:string; generated_offer_revision:string|null; generated_offer_document:unknown; generated_offer_pdf?:string };
        if (!row?.candidate_approval_id || !canUseCandidate(await candidateConsent(db,org,row.candidate_id))) throw new CandidateActionError(404,'Offer unavailable.');
        if (download) {
            if (!row.generated_offer_pdf) throw new CandidateActionError(404,'Generate the letter first.');
            return new Response(new Uint8Array(Buffer.from(row.generated_offer_pdf,'base64')), {headers:{...privateHeaders,'Content-Type':'application/pdf','Content-Disposition':'inline; filename="Generated offer letter.pdf"','X-Content-Type-Options':'nosniff'}});
        }
        if (row.status !== 'accepted') throw new CandidateActionError(409,'Generate the final letter after acceptance of the LOI.');
        if (document) {
            if (body.revision !== row.generated_offer_revision) throw new CandidateActionError(409,'The draft changed. Reopen the editor.');
            const bytes = await printFinalLetter(document);
            if (bytes.length > 4*1024*1024) throw new CandidateActionError(400,'The PDF exceeds 4 MB. Choose smaller images.');
            const revision = randomUUID();
            const write = db.from('recruitment_offers').update({generated_offer_document:document, generated_offer_revision:revision, generated_offer_pdf:bytes.toString('base64'), updated_by:auth.user.id, updated_at:new Date().toISOString()})
                .eq('organization_id',org).eq('id',id).eq('status','accepted');
            const saved = await (row.generated_offer_revision ? write.eq('generated_offer_revision',row.generated_offer_revision) : write.is('generated_offer_revision',null)).select('id').maybeSingle();
            if (saved.error?.code === 'P4201') throw new CandidateActionError(409,saved.error.message);
            if (saved.error) throw saved.error;
            if (!saved.data) throw new CandidateActionError(409,'The draft changed. Reopen the editor.');
            return NextResponse.json({revision});
        }
        if (row.generated_offer_document) return NextResponse.json({document:row.generated_offer_document, revision:row.generated_offer_revision},{headers:privateHeaders});
        const [person,approval,position,template] = await Promise.all([
            db.from('candidates').select('full_name').eq('organization_id',org).eq('id',row.candidate_id).single(),
            db.from('recruitment_candidate_approvals').select('details').eq('organization_id',org).eq('id',row.candidate_approval_id).single(),
            db.from('candidate_positions').select('title,location').eq('organization_id',org).eq('id',row.position_id).single(),readFinalTemplate(db,org),
        ]);
        if (person.error || approval.error || position.error) throw person.error || approval.error || position.error;
        const lines = row.breakup ?? {};
        const groups = !ctcSnapshot(lines) && Object.keys(lines).length ? (await loadRecruitmentConfig(db,org)).outreach.offer : undefined;
        const values = {candidate_name:person.data.full_name,role:approval.data.details?.profile || position.data.title, location:approval.data.details?.location || position.data.location,
            ctc:Number(row.proposed_ctc).toLocaleString('en-IN'),date:new Date().toLocaleDateString('en-GB',{timeZone:'Asia/Kolkata'}),
            joining_date:row.joining_date?.slice(0,10).split('-').reverse().join('/'),salary_rows:salaryRows(lines,Number(row.proposed_ctc),groups)};
        return NextResponse.json({document:fillLetter(template,values), revision:null},{headers:privateHeaders});
    } catch (error) { return errorResponse(error,"Couldn't prepare the offer letter"); }
}
export const GET = (request: Request) => handle(request,false);
export const PUT = (request: Request) => handle(request,true);
