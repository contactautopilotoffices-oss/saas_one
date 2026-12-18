import {NextResponse} from 'next/server';
import {createClient} from '@/frontend/utils/supabase/server';
import {getCandidatesAdmin} from '@/backend/lib/candidates/access';
import {finishProvider} from '@/backend/lib/candidates/provider-connections';
export async function GET(request:Request){const db=await createClient(),{data:{user}}=await db.auth.getUser();if(!user)return new Response('Sign in with the account that started this connection.',{status:401});const q=new URL(request.url).searchParams;try{const done=await finishProvider(getCandidatesAdmin(),user.id,q.get('state')||'',q.get('code')||'');return NextResponse.redirect(new URL(done.provider==='google_sheets'?`/${encodeURIComponent(done.orgId)}/hr-forms`:'/recruitment?view=email',request.url));}catch{return new Response('Connection failed or expired. Return to Recruitment Email, check provider credentials and start again.',{status:400});}}
