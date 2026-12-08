import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright";
import { GET } from "../../app/api/public/hr-onboarding/route";

test("candidate downloads a letter and uploads a correction at desktop and phone widths",async()=>{
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    ["C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium"].find(existsSync)});
  try {
    for (const width of [390,1440]) {
      const page = await browser.newPage({viewport:{width,height:900}});
      const item = {id:"test-item",originalId:"issued-letter",label:"Signed appointment letter",required:true,
        appointmentLetter:true,hasOriginal:true,status:"rejected",note:"Please include the last page."};
      const pdf = Buffer.from("%PDF-1.4\nfixture\n%%EOF");
      let uploaded = false;
      const shell = GET();
      const html = await shell.text();
      await page.route("https://portal.test/**",async route=>{
        const request = route.request();
        const url = new URL(request.url());
        assert.equal(url.hash,"");
        if (url.pathname.startsWith("/apply/assets/")) {
          const js = url.pathname.endsWith(".js");
          return route.fulfill({contentType:js ? "application/javascript" : "text/css",body:readFileSync("public"+url.pathname)});
        }
        if (request.method()==="GET") return route.fulfill({headers:Object.fromEntries(shell.headers),body:html});
        assert.equal(request.headers().authorization,"Bearer test-private-link");
        if (!url.search) return route.fulfill({json:{items:[item]}});
        assert.equal(url.searchParams.get("original"),item.originalId);
        if (request.method()==="POST") return route.fulfill({contentType:"application/pdf",body:pdf});
        assert.deepEqual(request.postDataBuffer(),pdf);
        uploaded = true;
        item.status="received";
        return route.fulfill({json:{ok:true}});
      });
      await page.goto("https://portal.test/api/public/hr-onboarding#test-private-link");
      await page.getByRole("button",{name:"Documents",exact:true}).click();
      await page.getByText("HR’s feedback: Please include the last page.").waitFor();
      const [download] = await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name:"Download appointment letter"}).click()]);
      assert.equal(download.suggestedFilename(),"appointment-letter.pdf");
      await page.getByLabel("Choose a file for Signed appointment letter").setInputFiles({name:"signed.pdf",mimeType:"application/pdf",buffer:pdf});
      await page.getByRole("button",{name:"Upload replacement"}).click();
      await page.getByRole("status").getByText("Signed appointment letter was received by HR.").waitFor();
      assert.ok(uploaded);
      assert.equal(await page.getByRole("button",{name:"Upload replacement"}).count(),0);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.close();
    }
  } finally { await browser.close(); }
});
