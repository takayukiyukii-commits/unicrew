"""別のプロジェクトは整理に限った番号を渡す。本人の別PCは提案にとどめて両方で確認する。"""
import json

from verify_workspace_tools import expect, sync_playwright, verify
from verify_link_tools import COMMANDS


def arrange(data):
    offices=json.loads(data["unicrew.offices.v1"])
    other=dict(offices[1],name="Third",id="outside",workspace="D:/away")
    data["unicrew.offices.v1"]=json.dumps([*offices,other])
    projects=json.loads(data["unicrew.projects.v1"])
    projects.append(dict(id="folder:d:/away",workspace=other["workspace"],conversations=[other]))
    data["unicrew.projects.v1"]=json.dumps(projects)


def scenario(browser,lang,width):
    def before(page):
        expect(page.locator("[data-boss-composer]").first).to_be_visible()
        page.keyboard.press("Control+Shift+p")
        field=page.locator("[data-command-palette] input")
        field.fill("自分の端末をつなぐ" if lang=="ja" else "Connect my devices")
        field.press("Enter")
        page.locator("[data-device-name]").fill("QA")
        page.locator("[data-device-panel] button[type=submit]").click()
        page.locator("[data-device-confirm]").click()
        page.locator("[data-device-advanced] > summary").click()
        expect(page.locator("[data-device-preview]")).to_be_visible()
        page.locator("[data-owner-close]").click()
        page.evaluate("window.peer='active'")

    def exercise(page,use):
        assert "Third" not in use("thread_list",{})
        use("thread_list",dict(allProjects=True),False)
        results=json.loads(use("thread_list",dict(allProjects=True)))
        assert results["groupOnly"] and "away" not in json.dumps(results)
        other=next(r["thread"] for r in results["conversations"] if not r["inProject"] and r["title"]=="Third")
        for action in ["thread_read","thread_organize","thread_send"]:
            extra={"thread_organize":{"placement":"pinned"},"thread_send":{"text":"No"}}.get(action,{})
            use(action,dict(thread=other,**extra),False,False)
        args=dict(threads=["current",other],topic="QA")
        use("thread_group",args,False)
        group=json.loads(use("thread_group",args))["groupId"]
        assert len(group)==36
        use("thread_group",args,False,False)
        rows=json.loads(use("thread_list",dict(allProjects=True)))["conversations"]
        assert {row["title"] for row in rows if row.get("groupId")==group}=={"First","Third"}
        handle=json.loads(use("environment_links",{}))["devices"][0]["environmentId"]
        invite=dict(threads=["current"],environmentId=handle,topic="QA",groupId=group)
        use("thread_group",dict(invite,threads=["current",other]),False,False)
        assert "Pending" in use("thread_group",invite)
        card=page.locator("[data-topic-notice]")
        expect(card).to_be_visible()
        for part in ("My laptop",group[:8],"First"):
            expect(card).to_contain_text(part)
        assert card.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        card.locator("[data-topic-decline]").click()
        expect(card).to_have_count(0)
        assert not page.evaluate("ownerCalls.includes('peer')")
        page.locator("[data-owner-close]").click()
        use("thread_group",invite,False,False)

    commands=COMMANDS.replace("grants:[]","grants:[],limits:{remote:'control',askOnly:false,outside:true}")
    verify(browser,lang,width,exercise=exercise,commands=commands,settings={"linkTools":True},before=before,arrange=arrange)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for locale in ("ja","en"):
            for w in (1360,420):
                scenario(browser,locale,w)
        browser.close()
