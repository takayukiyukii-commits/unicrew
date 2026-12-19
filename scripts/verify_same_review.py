"""作業場所の再表示は、同じ接続・同じ内容だけ。許可の取り消しや作業状況の変化で戻す。"""
from verify_workspace_tools import verify, sync_playwright, expect

STUB="""
case 'workspace_status':
  return {paths:window.changedStatus?[{path:'test.txt',working:'M'}]:[], history:{branch:'main',commits:[]}};
"""


def checks(page, use):
    live=page.locator("[data-review-active]:visible").first
    original=use("worktree_status",{},remember=True)
    expect(live).to_have_attribute("data-review-active","worktree_status")
    assert original==use("worktree_status",{},review=False)
    assert "main" in use("worktree_list",{})
    page.evaluate("window.changedStatus=true")
    assert original!=use("worktree_status",{})
    expect(live).to_have_count(0)
    use("worktree_list",{},allow=False,remember=True)
    expect(live).to_have_count(0)
    use("worktree_list",{},remember=True)
    use("worktree_list",{},review=False)
    use("worktree_list",dict(offset=0))
    expect(live).to_have_count(0)
    use("worktree_list",{},remember=True)
    live.get_by_role("button").click()
    expect(live).to_have_count(0)
    use("worktree_list",{})
    use("thread_list",{},allow=False)
    use("worktree_status",{},remember=True)
    session=page.evaluate("calls.find(v=>v.cmd==='agent_send').id")
    page.evaluate("emitAgent",dict(kind="result",session_id=session,subtype="success",cost_usd=None,usage=None))
    page.reload()
    page.locator("[data-boss-composer]:visible").first.wait_for()
    expect(live).to_have_count(0)


if __name__=="__main__":
    with sync_playwright() as driver:
        browser=driver.chromium.launch(headless=True)
        for lang in ("ja","en"):
            for width in (1360,420):
                verify(browser,lang,width,checks,STUB)
                print(lang,width,"OK",flush=True)
        browser.close()
