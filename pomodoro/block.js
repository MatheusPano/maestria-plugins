// O bloqueio de sites no foco: enquanto um foco está começado (rodando ou
// pausado no meio), os sites da lista não abrem em nenhum navegador do
// computador.
//
// Quem bloqueia é o /etc/hosts, que só o root escreve. Por isso um ajudante
// (`block/maestria-pomodoro-block`) instalado uma vez em /usr/local/sbin, com
// uma regra do sudo que deixa só você rodá-lo sem senha. A instalação pede a
// senha pelo pkexec; dali em diante o plugin liga e desliga sozinho.
//
// O ajudante também escreve a regra URLBlocklist do Chrome, do Chromium e do
// Brave: lá o site aparece como bloqueado, com os subdomínios.
//
// Só no Linux. Quando o ajudante do plugin é mais novo que o instalado
// (`VERSION` no ajudante), a aba oferece atualizar: pede a senha de novo.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const HELPER = '/usr/local/sbin/maestria-pomodoro-block';
const HELPER_SRC = path.join(__dirname, 'block', 'maestria-pomodoro-block');
const INSTALLER = path.join(__dirname, 'block', 'install.sh');
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const DOMAIN = new RegExp(`^(?:${LABEL}\\.)+[a-z]{2,63}$`);

/** O domínio de [input] como se digita ou se cola da barra de endereço, sem o
 * `www.`; null quando não é um domínio. */
function normalizeSite(input) {
  let d = String(input || '').trim().toLowerCase();
  d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  d = d.split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/\.$/, '');
  if (d.startsWith('www.')) d = d.slice(4);
  return d.length <= 253 && DOMAIN.test(d) ? d : null;
}

/** A lista como se escreve no modal: separada por vírgula, espaço, ponto e
 * vírgula ou linha. `sites` sem repetir, na ordem; `bad`, o que não é site. */
function parseSites(text) {
  const sites = [];
  const bad = [];
  for (const part of String(text || '').split(/[\s,;]+/)) {
    if (!part) continue;
    const d = normalizeSite(part);
    if (!d) bad.push(part);
    else if (!sites.includes(d)) sites.push(d);
  }
  return { sites, bad };
}

/** Se agora é hora de bloquear: o foco começado e algum site na lista. */
function shouldBlock(s, sites) {
  if (!Array.isArray(sites) || sites.length === 0) return false;
  return s.phase === 'focus' && (s.running || s.left != null);
}

/** A `VERSION` do ajudante que vem com o plugin. */
function bundledVersion() {
  const m = /^VERSION = (\d+)$/m.exec(fs.readFileSync(HELPER_SRC, 'utf8'));
  return m ? Number(m[1]) : 0;
}

function run(cmd, args) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => resolve({ code: -1, out: '', err: e.message }));
    p.on('exit', (code) => resolve({ code, out: out.trim(), err: err.trim() }));
  });
}

/** Aplica no sistema a lista que vale agora, uma chamada por vez e sempre a
 * mais recente. `applied` é o que já está no /etc/hosts (null: não se sabe). */
function createBlocker({ log = () => {} } = {}) {
  const st = { supported: process.platform === 'linux', installed: false, outdated: false, applied: null, error: '' };
  let want = null;
  let busy = null;

  async function check() {
    if (!st.supported) return false;
    // O arquivo e a regra do sudo: com a senha do sudo ainda em cache, o
    // `-l` passa mesmo sem a regra, por isso o arquivo também.
    const r = fs.existsSync(HELPER) ? await run('sudo', ['-n', '-l', HELPER]) : { code: 1 };
    st.installed = r.code === 0;
    if (st.installed) {
      // O ajudante da versão 1 não tem o `version`: sai com erro, e conta como velho.
      const v = await run('sudo', ['-n', HELPER, 'version']);
      st.outdated = !(v.code === 0 && Number(v.out) >= bundledVersion());
    }
    return st.installed;
  }

  async function flush() {
    while (want !== null && want !== st.applied) {
      const target = want;
      const domains = target ? target.split(' ') : [];
      const r = await run('sudo', ['-n', HELPER, ...(domains.length ? ['block', ...domains] : ['unblock'])]);
      if (r.code !== 0) {
        st.error = r.err || `o ajudante saiu com ${r.code}`;
        log('bloqueio:', st.error);
        // Sem o ajudante (ou sem a regra do sudo), não adianta tentar de novo
        // a cada segundo: espera a instalação.
        st.installed = false;
        return;
      }
      st.error = '';
      st.installed = true;
      st.applied = target;
    }
  }

  /** Bloqueia [domains] (lista vazia: libera). */
  function sync(domains) {
    // Sem o ajudante não há o que chamar: a instalação chama de novo.
    if (!st.supported || !st.installed) return Promise.resolve();
    want = [...domains].sort().join(' ');
    if (!busy) busy = flush().finally(() => (busy = null));
    return busy;
  }

  /** A instalação: pede a senha pelo pkexec. */
  async function install() {
    const r = await run('pkexec', ['/bin/sh', INSTALLER, os.userInfo().username, HELPER_SRC]);
    if (r.code !== 0) {
      // 126/127: a janela da senha foi fechada ou recusada.
      st.error = r.code === 126 || r.code === 127 ? 'Instalação cancelada' : r.err || `pkexec saiu com ${r.code}`;
      return false;
    }
    st.error = '';
    st.applied = null;
    return check();
  }

  /** Esquece o que está aplicado: o próximo sync escreve de novo. */
  function forget() {
    st.applied = null;
  }

  return { state: st, check, sync, install, forget };
}

module.exports = { normalizeSite, parseSites, shouldBlock, createBlocker, bundledVersion, HELPER };
