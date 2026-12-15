/* ================= 个人案例库（1.10.0） =================
 * - 只显示用户自己的案例（本机）。AI 在任务节点按条件自动参考。
 * - 问题解决后在回复下面提示一次"保存为案例"，用户预览、编辑后确认才写入。
 */
'use strict';
Z.Cases = {
  tab: 'active',
  LEVEL: { board_verified: ['板上验证通过', 'ok'], flash_verified: ['烧录并校验', 'ok'], compile_verified: ['编译通过', 'ok'], user_confirmed: ['用户确认', ''], none: ['没有验证依据', 'warn'] },
  REASONS: [['not_applicable', '不适用于我的情况'], ['steps_wrong', '步骤不对或不完整'], ['conditions_wrong', '芯片 / IDE 等条件不对'], ['outdated', '已经过时'], ['wrong', '内容错误']],

  condText(c) {
    if (!c) return '未填写';
    const k = (o, f) => (!o ? '未知' : o.kind === 'na' ? '不涉及' + (o.basis ? `（${o.basis}）` : '') : o.kind === 'unknown' ? '未知' : f(o));
    return [
      '芯片：' + k(c.chip, (o) => (o.kind === 'series' ? o.value + ' 系列' : o.value)),
      '外设：' + k(c.peripherals, (o) => (o.values || []).join('、')),
      'IDE：' + k(c.ide, (o) => o.name + (o.versions ? (o.versions.set ? ' ' + o.versions.set.join(' / ') : ` ${o.versions.min || ''}～${o.versions.max || ''}`) : '')),
    ].join(' · ');
  },

  async open(tab) {
    if (tab) this.tab = tab;
    this.m = Z.modal({ title: '我的案例库', cls: 'wide', body: `<div class="row"><div class="seg grow" data-ct><button data-v="active" class="${this.tab === 'active' ? 'on' : ''}">使用中</button><button data-v="archived" class="${this.tab === 'archived' ? 'on' : ''}">已归档</button></div></div>
      <div class="small muted" style="margin:8px 0">案例只保存在这台电脑，离线也能用。遇到同样芯片、外设、IDE 的问题时，AI 会自动参考少量相关案例；长期没有用上的案例会自动归档，随时可以恢复。</div><div data-cb></div>`, foot: null });
    Z.$$('[data-ct] button', this.m.el).forEach((b) => { b.onclick = () => { this.tab = b.dataset.v; Z.$$('[data-ct] button', this.m.el).forEach((x) => x.classList.toggle('on', x === b)); this.paint(); }; });
    this.paint();
  },

  card(c) {
    const lv = this.LEVEL[(c.verification || {}).level] || this.LEVEL.none;
    return `<div class="hw-sec case-card" data-c="${Z.esc(c.id)}"><div class="row"><b class="grow">${Z.esc(c.title || c.symptom)}</b><span class="tag ${lv[1]}">${lv[0]}</span>${c.paused ? '<span class="tag warn">已暂停推荐</span>' : ''}${c.rev > 1 ? `<span class="tag">第 ${c.rev} 版</span>` : ''}</div>
      ${c.symptom && c.symptom !== c.title ? `<div class="small"><b>现象：</b>${Z.esc(c.symptom)}</div>` : ''}
      ${(c.steps || []).length ? `<div class="small"><b>有效步骤：</b>${(c.steps || []).map(Z.esc).join('；')}</div>` : ''}
      ${(c.failed || []).length ? `<div class="small muted"><b>无效尝试：</b>${(c.failed || []).map(Z.esc).join('；')}</div>` : ''}
      <div class="small"><b>根因：</b>${c.cause && c.cause.text ? Z.esc(c.cause.text) + (c.cause.level === 'hypothesis' ? '（待验证）' : '') : '未确定'}</div>
      <div class="small muted">${Z.esc(this.condText(c.conditions))}${(c.conditions_errors || []).length ? ' · <span style="color:var(--warn)">条件不完整，不参与自动参考</span>' : ''}</div>
      <div class="row" style="margin-top:8px"><span class="small muted grow">${c.scope === 'general' ? '通用' : '项目专用' + (c.project_name ? '「' + Z.esc(c.project_name) + '」' : '')} · ${Z.fmtTime(c.updated_at)}${c.status === 'archived' && c.status_reason ? ' · ' + Z.esc(c.status_reason) : ''}</span>
        <button class="btn sm" data-ed>编辑</button>${c.status === 'archived' ? '<button class="btn sm" data-rs>恢复</button>' : '<button class="btn ghost sm" data-ar>归档</button>'}<button class="btn ghost sm danger" data-rm>删除</button></div></div>`;
  },

  async paint() {
    const box = Z.$('[data-cb]', this.m.el);
    const list = await Z.call('cases:list', { status: this.tab });
    box.innerHTML = list.length ? list.map((c) => this.card(c)).join('') : `<div class="empty small">${this.tab === 'active' ? '还没有案例。问题解决后，ZCraft 会在回复下面问你是否保存为案例。' : '没有归档的案例。'}</div>`;
    for (const c of list) {
      const el = Z.$(`[data-c="${c.id}"]`, box);
      Z.$('[data-rm]', el).onclick = async () => { if (await Z.confirm('删除案例', '从本机删除这条案例，删除后不能恢复。', { ok: '删除', danger: true })) { await Z.call('cases:remove', c.id); this.paint(); } };
      Z.$('[data-ed]', el).onclick = () => this.editor({ ...c }, { mode: 'edit' });
      const ar = Z.$('[data-ar]', el), rs = Z.$('[data-rs]', el);
      if (ar) ar.onclick = async () => { await Z.call('cases:setStatus', c.id, 'archived', '手动归档'); this.paint(); };
      if (rs) rs.onclick = async () => { await Z.call('cases:setStatus', c.id, 'active'); Z.toast('已恢复，重新参与自动参考', 'ok'); this.paint(); };
    }
  },

  /** 编辑器：保存新案例（预览可编辑）或编辑已有案例 */
  editor(d, { mode, key, similar = [], onDone } = {}) {
    const cond = d.conditions || {};
    const kindSel = (name, o, kinds) => `<select class="input" data-k="${name}" style="width:auto">${kinds.map(([v, n]) => `<option value="${v}" ${o && o.kind === v ? 'selected' : ''}>${n}</option>`).join('')}</select>`;
    const ideVer = cond.ide && cond.ide.versions ? (cond.ide.versions.set ? cond.ide.versions.set.join(',') : `${cond.ide.versions.min || ''}-${cond.ide.versions.max || ''}`) : '';
    const sim = similar.length ? `<div class="hw-sec small" data-sim><b>发现相似的案例</b>，可以补充到已有案例（生成新修订，不丢原内容），或作为新案例保存：${similar.map((x) => `<label class="row" style="gap:6px;margin-top:4px"><input type="radio" name="merge" value="${Z.esc(x.id)}">补充到「${Z.esc(x.title)}」</label>`).join('')}<label class="row" style="gap:6px;margin-top:4px"><input type="radio" name="merge" value="" checked>作为新案例保存</label></div>` : '';
    const ev = d.verification || {};
    const m = Z.modal({
      title: mode === 'edit' ? '编辑案例' : '保存为案例', cls: 'wide',
      body: `<div class="form">${mode === 'edit' ? '' : `<div class="small muted">问题已经解决。保存后只在这台电脑上使用；下面的内容可以修改。</div>`}
        <div class="hw-sec small"><b>验证依据：</b>${(ev.items || []).map(Z.esc).join('；') || '没有'}<span class="muted">（编译、烧录、板上验证、用户确认分开记录；烧录成功不等于功能正常）</span></div>
        ${sim}
        <label>标题<input class="input" data-f="title" value="${Z.esc(d.title || '')}"></label>
        <label>现象 / 报错<textarea class="input" rows="2" data-f="symptom">${Z.esc(d.symptom || '')}</textarea></label>
        <label>有效解决步骤（每行一条）<textarea class="input" rows="3" data-f="steps">${Z.esc((d.steps || []).join('\n'))}</textarea></label>
        <label>无效尝试（每行一条，可留空）<textarea class="input" rows="2" data-f="failed">${Z.esc((d.failed || []).join('\n'))}</textarea></label>
        <div class="row" style="gap:8px"><label class="grow">根因（可以不填）<input class="input" data-f="cause" value="${Z.esc((d.cause && d.cause.text) || '')}"></label>
          <label>根因状态<select class="input" data-f="cause_level"><option value="unknown">未确定</option><option value="hypothesis" ${d.cause && d.cause.level === 'hypothesis' ? 'selected' : ''}>待验证</option><option value="confirmed" ${d.cause && d.cause.level === 'confirmed' ? 'selected' : ''}>已确认</option></select></label></div>
        <div class="hw-sec"><b class="small">适用条件（决定以后什么时候自动参考；"未知"不会被当成通用）</b>
          <div class="row" style="gap:6px;margin-top:6px"><span class="small" style="width:56px">芯片</span>${kindSel('chip', cond.chip, [['model', '具体型号'], ['series', '系列'], ['na', '不涉及'], ['unknown', '未知']])}<input class="input grow" data-v="chip" value="${Z.esc((cond.chip && (cond.chip.value || cond.chip.basis)) || '')}" placeholder="型号 / 系列，或「不涉及」的依据"></div>
          <div class="row" style="gap:6px;margin-top:6px"><span class="small" style="width:56px">外设</span>${kindSel('peripherals', cond.peripherals, [['list', '涉及'], ['na', '不涉及'], ['unknown', '未知']])}<input class="input grow" data-v="peripherals" value="${Z.esc((cond.peripherals && ((cond.peripherals.values || []).join(',') || cond.peripherals.basis)) || '')}" placeholder="USART,DMA（逗号分隔），或「不涉及」的依据"></div>
          <div class="row" style="gap:6px;margin-top:6px"><span class="small" style="width:56px">IDE</span>${kindSel('ide', cond.ide, [['named', '指定'], ['na', '不涉及'], ['unknown', '未知']])}<select class="input" data-v="ide_name" style="width:auto">${['Keil MDK', 'Keil C51', 'ZCraft 内置 GCC', 'ZCraft 内置 SDCC', 'Arduino CLI', 'Arduino IDE', 'STM32CubeIDE', 'IAR', 'PlatformIO'].map((n) => `<option ${cond.ide && cond.ide.name === n ? 'selected' : ''}>${n}</option>`).join('')}</select><input class="input grow" data-v="ide_ver" value="${Z.esc(ideVer)}" placeholder="版本：5.38 或 5.30-5.39，留空=不限"><input class="input" data-v="ide_basis" style="width:180px" value="${Z.esc((cond.ide && cond.ide.basis) || '')}" placeholder="不涉及的依据"></div>
          <label class="row small" style="gap:6px;margin-top:6px"><input type="checkbox" data-f="general" ${d.scope === 'general' ? 'checked' : ''}>通用（所有项目都可以参考；不勾选则只在这个项目里参考）</label></div>
        <div class="msg-error small hidden" data-err></div></div>`,
      foot: `${mode === 'edit' ? '<button class="btn" data-c>取消</button>' : '<button class="btn" data-no>不保存</button>'}<button class="btn primary" data-ok>${mode === 'edit' ? '保存修改' : '保存到我的案例'}</button>`,
    });
    const val = (s) => Z.$(s, m.el);
    const collect = () => {
      const lines = (s) => val(s).value.split('\n').map((x) => x.trim()).filter(Boolean);
      const k = (n) => val(`[data-k="${n}"]`).value;
      const v = (n) => val(`[data-v="${n}"]`).value.trim();
      const ver = v('ide_ver');
      const c = {
        ...cond,
        chip: k('chip') === 'model' || k('chip') === 'series' ? { kind: k('chip'), value: v('chip').toUpperCase() } : k('chip') === 'na' ? { kind: 'na', basis: v('chip') } : { kind: 'unknown' },
        peripherals: k('peripherals') === 'list' ? { kind: 'list', values: v('peripherals').split(/[,，、\s]+/).filter(Boolean).map((x) => x.toUpperCase()) } : k('peripherals') === 'na' ? { kind: 'na', basis: v('peripherals') } : { kind: 'unknown' },
        ide: k('ide') === 'named' ? { kind: 'named', name: v('ide_name'), versions: !ver ? null : /-/.test(ver) ? { min: ver.split('-')[0].trim(), max: ver.split('-')[1].trim() } : { set: ver.split(/[,，\s]+/).filter(Boolean) } } : k('ide') === 'na' ? { kind: 'na', basis: v('ide_basis') } : { kind: 'unknown' },
      };
      return { ...d, title: val('[data-f="title"]').value.trim(), symptom: val('[data-f="symptom"]').value.trim(), steps: lines('[data-f="steps"]'), failed: lines('[data-f="failed"]'), cause: { text: val('[data-f="cause"]').value.trim(), level: val('[data-f="cause_level"]').value }, conditions: c, scope: val('[data-f="general"]').checked ? 'general' : 'project' };
    };
    const c0 = val('[data-c]'), no = val('[data-no]');
    if (c0) c0.onclick = () => m.close();
    if (no) no.onclick = async () => { await Z.call('cases:declineSave', key); m.close(); if (onDone) onDone('declined'); };
    val('[data-ok]').onclick = async () => {
      const x = collect();
      const err = val('[data-err]');
      if (!x.title || !x.symptom || !x.steps.length) { err.textContent = '标题、现象和有效步骤都要填写'; err.classList.remove('hidden'); return; }
      const ce = await Z.call('cases:validate', x.conditions);
      if (ce.length) { err.textContent = ce.join('；') + '。可以保存，但条件不完整的案例不会被自动参考。'; err.classList.remove('hidden'); if (!err.dataset.warned) { err.dataset.warned = '1'; return; } }
      if (mode === 'edit') await Z.try('cases:update', d.id, x);
      else {
        const pick = m.el.querySelector('input[name="merge"]:checked');
        const r = await Z.try('cases:save', x, pick && pick.value ? { mergeInto: pick.value } : {});
        if (!r) return;
        await Z.call('cases:markSaved', key);
        Z.toast(pick && pick.value ? '已补充到已有案例' : '已保存到我的案例', 'ok');
      }
      m.close();
      if (onDone) onDone('saved');
      if (this.m && document.body.contains(this.m.el)) this.paint();
    };
  },

  /** 回复下面的"保存为案例"提示：同一问题只提示一次，保存或不保存后不再出现 */
  async suggestEl(box, sg) {
    const st = await Z.call('cases:promptState', sg.key);
    if (st !== 'prompted') return;
    const lv = this.LEVEL[(sg.evidence || {}).level] || this.LEVEL.none;
    box.innerHTML = `<div class="case-suggest hw-sec"><div class="row"><span class="grow small">${Z.icon('save')} 这个问题已经解决（<span class="tag ${lv[1]}">${lv[0]}</span>）。要保存为案例吗？以后遇到同样的问题，AI 会参考它。</span>
      <button class="btn sm primary" data-sv>预览并保存</button><button class="btn ghost sm" data-ns>不用了</button></div></div>`;
    Z.$('[data-sv]', box).onclick = () => this.editor(sg.draft, { mode: 'new', key: sg.key, similar: sg.similar || [], onDone: () => { box.innerHTML = ''; } });
    Z.$('[data-ns]', box).onclick = async () => { await Z.call('cases:declineSave', sg.key); box.innerHTML = ''; };
  },

  /** 回复下面"参考了哪些案例"，每条可以标记"这条不准" */
  refEl(list) {
    const el = Z.html(`<div class="case-refs small"><span class="muted">${Z.icon('book')} 参考了 ${list.length} 条相似案例（相似案例不等于当前故障的结论）：</span>${list.map((c, i) => `<span class="case-ref" data-i="${i}" title="${Z.esc((c.match || []).join('；'))}"><span class="tag">${c.source === 'personal' ? '我的案例' : '共享案例'}</span>${Z.esc(c.title)}${c.stale ? '<span class="muted">（共享库较久没有同步，可能已过期）</span>' : ''}<button class="link small" data-na>这条不准</button></span>`).join('')}</div>`);
    Z.$$('.case-ref', el).forEach((r) => {
      const c = list[Number(r.dataset.i)];
      Z.$('[data-na]', r).onclick = () => {
        const m = Z.modal({ title: '这条不准', cls: 'narrow', body: `<div class="form"><div class="small muted">标记后这条案例会立即降低推荐优先级${c.source === 'shared' ? '；同时匿名告诉后台，供管理员复核' : ''}。</div>${this.REASONS.map(([v, n], i) => `<label class="row" style="gap:6px"><input type="radio" name="r" value="${v}" ${i ? '' : 'checked'}>${n}</label>`).join('')}${c.source === 'personal' ? '<label>补充说明（可选）<input class="input" data-note></label>' : ''}</div>`, foot: '<button class="btn" data-c>取消</button><button class="btn primary" data-ok>确定</button>' });
        Z.$('[data-c]', m.el).onclick = () => m.close();
        Z.$('[data-ok]', m.el).onclick = async () => {
          const reason = m.el.querySelector('input[name="r"]:checked').value;
          const note = Z.$('[data-note]', m.el);
          await Z.try('cases:notAccurate', { source: c.source, id: c.id, rev: c.rev, reason, note: note ? note.value : '' });
          m.close();
          r.classList.add('marked');
          Z.$('[data-na]', r).outerHTML = '<span class="muted">已标记不准</span>';
        };
      };
    });
    return el;
  },
};
