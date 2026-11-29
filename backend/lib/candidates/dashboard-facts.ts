import type {RecruitmentDashboard} from './types';

export function briefingFacts(data:RecruitmentDashboard,scope:'mine'|'team',now:Date) {
  const work=scope==='mine'?data.myWork:data.today;
  if(!work)throw new Error('Personal dashboard not available');
  const scheduled=work.interviews.filter(iv=>iv.status==='scheduled');
  const next=scheduled.find(iv=>Date.parse(iv.at)>=+now);
  return {
    remaining:String(scheduled.filter(iv=>Date.parse(iv.at)>=+now).length),completed:String(work.interviews.filter(iv=>iv.status==='done').length),
    attendance:String(scheduled.filter(iv=>Date.parse(iv.at)<+now).length),
    emails:String(work.emails?.length??0),profiles:String(work.emails?.reduce((n,m)=>n+m.profiles,0)??0),
    scorecards:String(work.scorecardsPending.length),waiting:String(work.waiting.length),offers:String(work.offersAwaiting.length),
    ...(next?{next:`${next.candidateName} at ${new Date(next.at).toLocaleTimeString('en-IN',{hour:'numeric',minute:'2-digit',timeZone:'Asia/Kolkata'})}`}:{})
  };
}

export function briefSnapshot(data:RecruitmentDashboard,scope:'mine'|'team',now:Date){
  const facts=briefingFacts(data,scope,now),work=scope==='mine'?data.myWork!:data.today;
  const next=work.interviews.find(iv=>iv.status==='scheduled'&&Date.parse(iv.at)>=+now);
  return JSON.stringify({...facts,next:next?[next.id,next.candidateName,new Date(next.at).toISOString()]:null,day:new Date(+now+5.5*3600_000).toISOString().slice(0,10)});
}
