"""初めて使う日の朝から終業まで。ブラウザーの時計を進め、PCの機能とAIには試験用の相手を使う。"""
import json
from datetime import datetime, timedelta, timezone

from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, sync_playwright
from verify_first_choices import CASES


def session(browser, lang, width):
    data={"unicrew.locale":lang}
    chosen="D:/trial/Daily"
    fake=CASES.replace("|| cmd==='agent_send'","")+"""
        case 'agent_permission_response': calls.push({cmd,...args});return;
        case 'plan_project_folder': return 'D:/trial/'+args.name;
        case 'create_project_folder': made.push({name:args.name,path:args.path}); return args.path;
"""
    api=BRIDGE.replace("DATA",json.dumps(data)).replace("window.sent = [];", "window.sent=[]; window.made=[];window.unexpected=[];window.starts=[];")
    api=api.replace("switch (cmd) {",fake).replace("window.sent.push(cmd);","if(cmd==='agent_start')starts.push(args.req);window.sent.push(cmd);")
    with browser.new_context(locale=lang,viewport={"width":width,"height":780},service_workers="block",timezone_id="Asia/Tokyo") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(api)
        ctx.set_default_timeout(12000)
        p=ctx.new_page()
        errors=[]
        p.on("pageerror",lambda e:errors.append(str(e)))
        def hour(n,minute=0):
            p.clock.set_fixed_time(datetime(2026,12,17,n,minute,tzinfo=timezone(timedelta(hours=9))))
        hour(9)
        p.goto(URL)
        start=p.locator('[data-start-choices]')
        expect(start).to_be_visible()
        expect(p.locator("[data-start-ready]")).to_have_value('codex')
        p.locator('[data-start-with]').click()
        setup=p.locator('[data-office-setup]')
        setup.locator('input:not([type=checkbox])').first.fill('Daily')
        expect(setup.locator('[data-planned-folder]')).to_contain_text(chosen)
        btn=setup.get_by_role('button',name='会話を始める' if lang=='ja' else 'Start conversation',exact=True)
        expect(btn).to_be_enabled()
        btn.click()
        field=p.locator('[data-boss-composer]:visible').first
        field.wait_for()
        assert p.evaluate("made")==[dict(name='Daily',path=chosen)]
        assert not p.evaluate("sent.includes('agent_send')||unexpected.length")
        field.fill('16 + 21')
        field.press('Enter')
        if field.input_value():field.press('Control+Enter')
        p.wait_for_function("calls.some(x=>x.cmd==='agent_send')")
        assert p.evaluate("starts.length===1")
        workday(p, field, hour, lang, width)
        assert not errors and not p.evaluate("unexpected.length"),errors[:2]


def workday(p, field, hour, lang, width):
    def seen(name):
        assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
        print(lang,width,name,flush=True)
    def focus():
        if not p.locator(".crew-project:visible").count():
            p.keyboard.press("Control+b")
        return p.locator(".crew-project:visible").first
    def history():return p.evaluate("JSON.parse(localStorage['unicrew.projects.v1'])[0].conversations")
    def send(text):
        field.fill(text)
        field.press('Enter')
        if field.input_value():field.press("Control+Enter")
        expect(field).to_have_value("")
    def turn(n):
        p.wait_for_function("n=>calls.filter(x=>x.cmd==='agent_send').length===n",arg=n)
        assert p.evaluate("starts.length>0 && starts.every(s=>s.permission_mode==='ask' && s.auth_mode==='subscription' && s.provider==='codex')")
        return p.evaluate("calls.filter(x=>x.cmd==='agent_send').at(-1)")
    def answer(agent,text):
        p.evaluate("emitAgent",dict(kind="assistant_text",session_id=agent,text=text))
        p.evaluate("emitAgent",dict(kind="result",session_id=agent,subtype="success",cost_usd=None,usage=None))
        expect(p.get_by_text(text,exact=True).first).to_be_visible()
        p.wait_for_function("k=>localStorage[k] && !JSON.parse(localStorage[k]).busy",arg=key)
    key=RUN+history()[0]['id']
    original=turn(1)
    assert '16 + 21' in original['text']
    answer(original['id'],'37')
    seen('09:00 first')
    hour(10)
    send('Choose a label')
    request=turn(2)
    private='Which label for the test?'
    ask=dict(kind='permission_request',session_id=request['id'],request_id='codex.1',tool_name='AskUserQuestion',
        input=dict(questions=[dict(id='q1',question=private,options=[dict(label='Blue'),dict(label='Green')])]))
    p.evaluate('emitAgent',ask)
    card=p.locator('[data-decision=question]:visible').first
    expect(card).to_contain_text(private)
    button=card.locator('.crew-decision-primary')
    expect(button).to_be_disabled()
    card.locator('[data-option="2"]').click()
    assert not p.evaluate("calls.some(x=>x.cmd==='agent_permission_response')")
    button.click()
    p.wait_for_function("calls.filter(x=>x.cmd==='agent_permission_response').length===1")
    row=p.evaluate("calls.filter(x=>x.cmd==='agent_permission_response')[0]")
    assert row['decision'].startswith("answer:") and json.loads(row["decision"][7:])==[dict(selected=[1])]
    assert p.evaluate("t=>Object.values(localStorage).every(s=>!s.includes(t))",private)
    answer(request['id'],'Green')
    seen('10:00 question')
    hour(11,55)
    send('Start a task')
    turn(3)
    send('Keep before lunch')
    send('Keep after lunch')
    p.wait_for_function("k=>JSON.parse(localStorage[k]).pending?.length===2",arg=key)
    p.locator('[data-stop]:visible').first.click()
    p.wait_for_function("k=>JSON.parse(localStorage[k]).pausedRequests?.length===2",arg=key)
    assert p.evaluate("calls.filter(x=>x.cmd==='agent_send').length===3")
    seen('11:55 stop')
    hour(13,30)
    assert not p.evaluate("unexpected.length")
    p.reload()
    field.wait_for()
    expect(p.get_by_text("37",exact=True).first).to_be_visible()
    assert not p.evaluate("sent.includes('agent_send')")
    kept=p.locator("[data-paused-requests]:visible").first
    kept.locator("summary").click()
    expect(kept.locator('[data-resume-request]')).to_have_count(2)
    field.fill('Unsaved')
    kept.locator('[data-resume-request]').last.click()
    resumed=turn(1)
    assert 'Keep after lunch' in resumed['text'] and 'Keep before lunch' not in resumed['text']
    expect(field).to_have_value('Unsaved')
    answer(resumed['id'],'Afternoon')
    p.evaluate('window.rejectChange=true')
    kept.locator('[data-remove-request]').click()
    p.wait_for_function("window.dialogs>=1")
    expect(kept.locator('[data-remove-request]')).to_have_count(1)
    p.evaluate('window.rejectChange=false')
    kept.locator('[data-remove-request]').click()
    p.wait_for_function('k=>!JSON.parse(localStorage[k]).pausedRequests?.length',arg=key)
    expect(field).to_have_value('Unsaved')
    field.fill("")
    seen('13:30 recover')
    hour(15,30)
    focus().click(button="right",position={'x':14,'y':10})
    p.locator('[data-thread-menu] [data-rename-list]').click()
    title=p.locator("dialog[data-list-title] input")
    title.fill("Day one")
    title.press("Enter")
    p.wait_for_function("JSON.parse(localStorage['unicrew.projects.v1'])[0].conversations[0].name==='Day one'")
    assert history()[0]['id']==key[len(RUN):]
    seen('15:30 organize')
    hour(18)
    assert not p.evaluate("unexpected.length")
    p.reload()
    field.wait_for()
    assert not p.evaluate("sent.includes('agent_send')")
    for text in ['37','Green','Afternoon']:
        expect(p.get_by_text(text,exact=True).first).to_be_visible()
    assert not kept.is_visible() and history()[0]['name']=='Day one'
    assert p.evaluate("t=>Object.values(localStorage).every(s=>!s.includes(t))",private)
    seen('18:00 return')

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch()
        for language in ('ja','en'):
            for width in (1360,420):
                session(browser, language, width)
        browser.close()
