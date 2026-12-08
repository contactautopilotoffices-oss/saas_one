(() => {
  const token = location.hash.slice(1);
  const status = document.getElementById("message");
  const root = document.getElementById("documents");
  async function request(method, item, body, action) {
    const params = item ? new URLSearchParams({item:item.id,...(item.originalId ? {original:item.originalId} : {})}) : null;
    const response = await fetch(location.pathname + (params ? "?" + params : action ? "?response="+action : ""), {
      method, headers: {Authorization: "Bearer " + token}, body, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw new Error((await response.json()).error || "Please try again.");
    return response;
  }
  function element(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  function run(button, work) {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await work(); }
      catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; }
    });
  }
  // Welcome → Offer → Documents, after the owner's HRMS walkthrough. The Documents step is the checklist as before.
  const STEPS = [["welcome","Welcome"],["offer","Offer"],["documents","Documents"]];
  let step = "welcome";
  function steps(items, welcome, offer) {
    const nav = document.createElement("nav");
    nav.className = "rf-card rf-steps"; nav.setAttribute("aria-label","Onboarding steps");
    const list = document.createElement("ol");
    STEPS.forEach(([key,label],index) => {
      const li = document.createElement("li"), button = document.createElement("button");
      button.type = "button"; button.className = "rf-step";
      if (key === step) button.setAttribute("aria-current","step");
      const dot = element("span",String(index + 1)); dot.className = "rf-step-dot"; dot.setAttribute("aria-hidden","true");
      button.append(dot,element("span",label));
      button.addEventListener("click",() => { step = key; render(); });
      li.append(button); list.append(li);
    });
    nav.append(list);
    const done = items.filter(i => i.status === "received" || i.status === "verified").length;
    const panel = element("section",""); panel.className = "rf-card";
    if (step === "welcome") {
      panel.append(element("h2","Welcome onboard!"));
      for (const line of (welcome || "For a smooth onboarding, please confirm your joining date and upload the documents HR has asked for. For any questions, reach out to HR.").split(/\n+/)) {
        if (line.trim()) panel.append(element("p",line.trim()));
      }
      panel.append(element("p",done + " of " + items.length + " documents uploaded."));
      const next = element("button","Continue"); next.className = "rf-primary";
      next.addEventListener("click",() => { step = "offer"; render(); });
      panel.append(next);
    } else if (step === "offer") {
      panel.append(element("h2","Your offer letter"));
      if (offer) {
        const download = element("button","Download offer letter"); download.className = "rf-secondary";
        run(download,async () => {
          const file = URL.createObjectURL(await (await fetch(location.pathname + "?offer=1",{method:"POST",headers:{Authorization:"Bearer " + token},cache:"no-store",credentials:"omit",referrerPolicy:"no-referrer"}).then(r => { if (!r.ok) throw new Error("Your offer letter is not available here. Ask HR for a copy."); return r; })).blob());
          const a = document.createElement("a"); a.href = file; a.download = "offer-letter.pdf"; a.click();
          setTimeout(() => URL.revokeObjectURL(file), 30_000);
        });
        panel.append(element("p","This is the offer letter HR sent you."),download);
      } else panel.append(element("p","Your offer letter was shared with you by email. Ask HR if you need another copy."));
      const next = element("button","Continue to documents"); next.className = "rf-primary";
      next.addEventListener("click",() => { step = "documents"; render(); });
      panel.append(next);
    }
    return {nav,panel};
  }
  let last = null;
  function render() {
    if (!last) return;
    const {items,joining,welcome,offer} = last;
    const {nav,panel} = steps(items,welcome,offer);
    root.replaceChildren(nav);
    if (step !== "documents") { root.append(panel); return; }
    renderDocuments(items,joining);
  }
  async function load(message) {
    last = await (await request("POST")).json();
    render();
    status.textContent = message || "";
  }
  function renderDocuments(items,joining) {
    if (joining && joining.date) {
      const section=element("section",""); section.className="rf-card";
      section.append(element("h2","Your joining date"),element("p",joining.date));
      if(joining.responded) section.append(element("p","HR received your response."));
      const confirm=element("button","Confirm joining date");
      run(confirm,async()=>{await request("POST",null,null,"confirm");await load("Joining date confirmed.");});
      const label=element("label","Message for HR "),note=document.createElement("textarea"); note.maxLength=500; label.append(note);
      const contact=element("button","Request a call about joining");
      run(contact,async()=>{if(!note.value.trim()) throw new Error("Write a short message for HR."); await request("POST",null,note.value,"contact");await load("Your message was sent to HR.");});
      section.append(confirm,label,contact);root.append(section);
    }
    for (const item of items) {
      const section = element("section", "");
      section.className = "rf-card";
      section.append(element("h2",item.label),element("p",(item.required ? "Required" : "Optional") + " · " +
        ({pending:"Waiting for upload", received:"Received by HR", rejected:"Correction requested", verified:"Verified by HR"})[item.status]));
      if (item.note) section.append(element("p","HR’s feedback: " + item.note));
      if (item.appointmentLetter && item.hasOriginal) {
        const download = element("button","Download appointment letter");
        download.className = "rf-secondary";
        run(download,async () => {
          const file = URL.createObjectURL(await (await request("POST",item)).blob());
          const a = document.createElement("a");
          a.href = file;
          a.download = "appointment-letter.pdf";
          a.click();
          setTimeout(() => URL.revokeObjectURL(file), 30_000);
        });
        section.append(download,element("p","Print and sign the letter, then upload a clear photo or scan of your signed copy."));
      }
      if (item.status === "pending" || item.status === "rejected") {
        if (item.appointmentLetter && !item.hasOriginal) {
          section.append(element("p","HR will add your appointment letter here."));
        } else {
          const label = element("label","Choose a file for " + item.label + " ");
          label.className = "rf-field";
          const input = document.createElement("input");
          input.type = "file";
          input.accept = "application/pdf,image/jpeg,image/png";
          label.append(input);
          const number=document.createElement("input");
          if (item.code==="pan" || item.code==="bank") {
            const numberLabel=element("label",item.code==="pan"?"PAN number ":"Bank account number ");
            number.autocomplete="off"; number.maxLength=item.code==="pan"?10:24;
            number.type="password"; if(item.code==="bank") number.inputMode="numeric";
            numberLabel.append(number); section.append(numberLabel);
          }
          const button = element("button", item.status === "rejected" ? "Upload replacement" : "Upload document");
          button.className = "rf-primary";
          run(button, async () => {
            const file = input.files[0];
            if (!file || !file.size || file.size > 3 * 1024 * 1024) throw new Error("Choose a non-empty file of up to 3 MB.");
            status.textContent = "Uploading " + item.label + "…";
            let body=file;
            if (item.code==="pan" || item.code==="bank") {
              if(!number.value.trim()) throw new Error("Enter the number shown on your proof document.");
              body=new FormData(); body.append("file",file); body.append("number",number.value.trim());
            }
            await request("PUT",item,body);
            await load(item.label + " was received by HR.");
          });
          section.append(label,button);
        }
      }
      root.append(section);
    }
  }
  load().catch(error => { status.textContent = error.message; });
})();
