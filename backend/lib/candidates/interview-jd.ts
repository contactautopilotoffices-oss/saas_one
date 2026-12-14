// Some pasted job descriptions have plain section titles instead of Markdown headings.
const roleHeading = /^(?:about (?:the|this) (?:role|position)|(?:job|role|position) (?:overview|summary|description)|(?:key |core |primary |job |roles (?:and|&) )?responsibilities|duties(?: and responsibilities)?|(?:key |technical |required |preferred |desired )?(?:skills|qualifications|requirements|competencies)|what you(?:'|’)ll (?:do|bring)|what we offer|benefits|candidate profile|key performance indicators(?: \(KPIs\))?)$/i;

export function splitInterviewJd(text: string, company: string, role: string | null) {
  const roleLines: string[] = [];
  const companyLines: string[] = [];
  let companyBlock: string[] | null = null;
  const companyHeadings = new Set(['about the company', 'about our company', 'about us', 'company overview', 'company profile', `about ${company.trim().toLowerCase()}`]);
  function finishCompany(hasNextHeading: boolean) {
    if (!companyBlock) return;
    const paragraphs = companyBlock.join('\n').trim().split(/\n\s*\n/);
    // Without a closing heading, keep subsequent unlabelled paragraphs visible in the JD.
    companyLines.push(hasNextHeading ? paragraphs.join('\n\n') : paragraphs.shift() || '');
    if (!hasNextHeading && paragraphs.length) roleLines.push(paragraphs.join('\n\n'));
    companyBlock = null;
  }
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const clean = line.trim();
    const label = clean.replace(/^#{1,6}\s+/, '').replace(/^(\*{1,2}|__)(.+)\1$/, '$2').replace(/:$/, '').trim();
    if (role && label.toLowerCase() === role.toLowerCase() && !roleLines.some(Boolean)) continue;
    const colon = label.indexOf(':');
    const companyHeading = companyHeadings.has((colon < 0 ? label : label.slice(0, colon)).toLowerCase());
    const heading = companyHeading || roleHeading.test(label) || /^#{1,6}\s|^(\*{1,2}|__).+\1$/.test(clean);
    if (heading) {
      finishCompany(true);
      if (companyHeading) companyBlock = colon >= 0 ? [label.slice(colon + 1).trim()] : [];
      else roleLines.push(`## ${label}`);
    } else {
      if (companyBlock && /^(?:location|department|job title|reporting to|employment type|experience|compensation):/i.test(clean)) finishCompany(true);
      (companyBlock ?? roleLines).push(line);
    }
  }
  finishCompany(false);
  return { jd: roleLines.join('\n').trim(), about: companyLines.join('\n').trim() };
}
