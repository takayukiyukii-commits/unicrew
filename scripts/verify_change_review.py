"""作業後の変更一覧、ステージごとの差分、連続行の引用と複数のメモを検査する。"""
import json
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

MOCK=r"""
        case 'workspace_change_list':
          window.readList=(window.readList??0)+1;
          if(args.workspace!=='D:/fixture')throw Error("wrong workspace");
          return {truncated:false,history:{branch:'topic',commits:[],comparison:null},paths:[
            {file:'report.txt',staged:true,working:true,staged_lines:{added:3,deleted:1,binary:false},
              working_lines:{added:1,deleted:0,binary:false}},
            {file:'other.txt',staged:false,working:true,working_lines:{added:window.readList,deleted:2,binary:false}}
          ]};
        case 'review_content':
          if(args.workspace!=='D:/fixture'||args.branch!=='topic'||args.head!==null) throw Error("wrong branch");
          (window.compared??=[]).push(args.file+'/'+args.comparison);
          if(args.comparison==='staged') return {original:'before\n',modified:'first\nsecond\nthird\n'};
          if(args.comparison==='unstaged')return {original:'first\nsecond\nthird\n',modified:'first\nsecond\nthird\nfourth\n'};
          return {original:'old\nitem\n',modified:'next file\nanother row\n'};
"""


def verify(browser,lang,width):
    data,_=seed(lang,None)
    # 右上のカードも同じ変更を読む。ここでは変更の欄が読む回数だけを数える。
    data["unicrew.detailsCard.v1"]="closed"
    errors=[]
    with browser.new_context(locale=lang,viewport={"width":width,"height":940},service_workers="block") as ctx:
        ctx.set_default_timeout(8500)
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {","switch (cmd) {"+MOCK))
        page=ctx.new_page()
        page.on("pageerror",lambda err: errors.append(str(err)))
        page.goto(URL)
        field=page.locator("[data-boss-composer]:visible").first
        field.fill("Check the document")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("sent.includes('agent_send')")
        field.fill("Existing draft")
        session=page.evaluate("calls.find(x=>x.cmd==='agent_send').id")
        changes=page.locator('.crew-side-tabs').get_by_role("tab",name="変更" if lang=="ja" else "Changes",exact=True)
        if not changes.is_visible():
            page.locator("[data-toggle-side]:visible").first.click()
        changes.click()
        counter=page.locator('[data-change-count="head"]:visible').first
        expect(counter).to_have_text("+1 / −2")
        page.evaluate("emitAgent",dict(kind="assistant_text",session_id=session,text="Complete"))
        page.evaluate("emitAgent",dict(kind="result",session_id=session,subtype="success",cost_usd=None,usage=None))
        expect(counter).to_have_text("+2 / −2")
        expect(page.locator('[data-change-count="staged"]:visible')).to_have_text("+3 / −1")
        page.locator('[data-open-change="staged"]:visible').click()
        panel=page.locator("section.unicrew-review:visible").first
        next_file=panel.locator("[data-next-file]")
        previous=panel.locator("[data-prev-file]")
        expect(previous).to_be_disabled()
        panel.locator('[data-review-line="after-3"]').click()
        panel.locator('[data-review-line="after-1"]').click()
        expect(panel.locator("[data-picked-lines]")).to_contain_text("first second third")
        expect(next_file).to_be_disabled()
        panel.locator("textarea").fill("Review A")
        panel.locator("[data-add-review]").click()
        expect(next_file).to_be_enabled()
        next_file.click()
        expect(panel.locator('[data-review-line="after-4"]')).to_contain_text("fourth")
        next_file.click()
        expect(next_file).to_be_disabled()
        panel.locator('[data-review-line="after-1"]').click()
        panel.locator("textarea").fill("Review B")
        panel.locator("[data-add-review]").click()
        previous.click()
        expect(panel.locator('[data-review-line="after-4"]')).to_be_visible()
        assert page.evaluate("compared") == ["report.txt/staged","report.txt/unstaged","other.txt/head","report.txt/unstaged"]
        if page.locator("[data-close-side]:visible").count():
            page.locator("[data-close-side]:visible").first.click()
        text=field.input_value()
        assert text.startswith("Existing draft\n\n") and "> first\n> second\n> third\nReview A" in text
        assert "other.txt" in text and "> next file\nReview B" in text and "fourth" not in text
        assert page.evaluate("sent.filter(x=>x==='agent_send').length===1")
        assert not errors,errors
        print(lang,width,"auto refresh, 3 diffs, 2 comments, no extra send OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for viewport in (1360,420):
                verify(browser,language,viewport)
        browser.close()
