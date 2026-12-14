/**
 * 08-qimai-login.js —— 使用七麦账号密码登录并把 Cookie 写入七麦账号池
 *
 * 凭据仅通过环境变量传入（QM_LOGIN_USER / QM_LOGIN_PASS / QM_LOGIN_ACCOUNT），
 * 不落盘、不打印到日志。
 * 若七麦触发滑块/图形/短信验证码，立即停止并输出 captcha_required: true（不尝试破解或绕过）。
 */
const { chromium } = require('playwright-core');
const { findEdge } = require('../lib/browser');
const qimaiPool = require('../lib/qimai-account-pool');
const qimaiClient = require('../lib/qimai-client');

const LOGIN_URL = 'https://www.qimai.cn/account/signin/r/%2Frank';

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function detectCaptcha(page) {
  try {
    return await page.evaluate(() => {
      const sel = [
        '.geetest_panel', '.geetest_widget', '.geetest_popup_box',
        '#nc_1_n1z', '.nc-container', '.tcaptcha-transform',
        'iframe[src*="captcha"]', 'iframe[src*="geetest"]', 'iframe[src*="tcaptcha"]',
        '[class*="captcha"]', '[id*="captcha"]',
      ].join(',');
      for (const el of document.querySelectorAll(sel)) {
        if (el.offsetParent !== null) return '页面弹出验证码组件';
      }
      const txt = (document.body && document.body.innerText) || '';
      if (/向右滑动|拖动滑块|安全验证|完成拼图|图形验证码|短信验证码/.test(txt)) {
        return '页面要求完成安全/验证码校验';
      }
      return '';
    });
  } catch (e) {
    return '';
  }
}

async function main() {
  const user = String(process.env.QM_LOGIN_USER || '').trim();
  const pass = String(process.env.QM_LOGIN_PASS || '');
  const accountId = String(process.env.QM_LOGIN_ACCOUNT || '').trim() || qimaiPool.readStore().active_id;

  if (!user || !pass) {
    emit({ ok: false, error: '七麦账号和密码不能为空' });
    process.exit(1);
  }
  const acct = qimaiPool.getAccount(accountId);
  if (!acct || acct.id !== accountId) {
    emit({ ok: false, error: '七麦账号槽位不存在：' + accountId });
    process.exit(1);
  }

  const exe = findEdge();
  const proxyRaw = qimaiPool.getSettings().proxy_url;
  let pwProxy = null;
  if (proxyRaw) {
    try {
      const pu = new URL(proxyRaw);
      pwProxy = { server: `${pu.protocol}//${pu.host}` };
      if (pu.username) pwProxy.username = decodeURIComponent(pu.username);
      if (pu.password) pwProxy.password = decodeURIComponent(pu.password);
    } catch (_) { pwProxy = null; }
  }
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      ...(exe ? { executablePath: exe } : {}),
      ...(pwProxy ? { proxy: pwProxy } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled'],
    });
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();

    let loginResp = null;
    page.on('response', async (res) => {
      try {
        const url = res.url();
        if (!/api\.qimai\.cn\/account(?:V\d+)?\/(signin|login|ucenterSignin)/i.test(url)) return;
        const json = await res.json().catch(() => null);
        if (json) loginResp = json;
      } catch (e) { /* ignore */ }
    });

    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.waitForSelector('input[name="username"]', { state: 'visible', timeout: 15000 });

    // 关掉可能遮挡的弹窗
    await page.evaluate(() => {
      document.querySelectorAll('.ivu-modal-close').forEach((el) => el.click());
    }).catch(() => {});

    await page.locator('input[name="username"]').fill(user);
    await page.locator('input[name="password"]').fill(pass);

    // 若有勾选协议复选框且未勾选，先勾选
    await page.evaluate(() => {
      document.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        if (!cb.checked && cb.offsetParent !== null) cb.click();
      });
    }).catch(() => {});

    const submit = page.locator('div.submit:has-text("登录"), button:has-text("登录")').first();
    await submit.click({ timeout: 5000 });

    // 等待登录响应、页面跳转或验证码出现
    let captchaMsg = '';
    for (let i = 0; i < 24; i++) {
      await page.waitForTimeout(500);
      captchaMsg = await detectCaptcha(page);
      if (captchaMsg) break;
      if (loginResp) {
        if (Number(loginResp.code) === 10000) break;
        // 非 10000（如密码错误/需验证）
        break;
      }
      if (!/\/account\/signin/i.test(page.url())) break;
    }

    if (captchaMsg) {
      emit({
        ok: false,
        captcha_required: true,
        error: `七麦登录触发了验证（${captchaMsg}），已停止自动操作，请改用「粘贴 Cookie」或通过共享浏览器登录后同步`,
      });
      return;
    }

    if (loginResp && Number(loginResp.code) !== 10000) {
      const msg = String(loginResp.msg || '登录未成功');
      const isCap = /验证|滑块|captcha|geetest/i.test(msg);
      const isIpBan = Number(loginResp.code) === 10605 || !!(loginResp.banip) || /当前网络或账号异常|半小时后重试/i.test(msg);
      if (isIpBan) {
        qimaiPool.recordIpCooldown({
          banip: loginResp.banip || '',
          code: loginResp.code,
          reason: msg,
          minutes: 35,
        });
      }
      emit({
        ok: false,
        captcha_required: isCap,
        code: loginResp.code,
        error: isCap
          ? `七麦登录要求验证（${msg}），已停止自动操作，请改用「粘贴 Cookie」`
          : (isIpBan
            ? `七麦登录被风控拦截（${loginResp.code}：${msg}），建议在本地电脑浏览器登录 qimai.cn 后复制 Cookie 粘贴到账号池，或配置代理 IP`
            : `七麦登录失败（${loginResp.code}）：${msg}`),
      });
      return;
    }

    // 稍等 Cookie 落稳
    await page.waitForTimeout(800);
    const cookies = await context.cookies(['https://www.qimai.cn/', 'https://api.qimai.cn/']);
    const cookieStr = cookies
      .filter((c) => ['qimai.cn', '.qimai.cn', 'api.qimai.cn'].includes(c.domain))
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');

    if (!cookieStr) {
      emit({ ok: false, error: '登录提交后未获取到七麦 Cookie，请检查账号密码是否正确' });
      return;
    }

    qimaiPool.updateAccount(accountId, { cookie: cookieStr });
    const status = await qimaiClient.checkLogin(false, accountId);
    if (!status.logged_in) {
      emit({ ok: false, error: status.reason || 'Cookie 未能通过七麦登录校验', status });
      return;
    }

    emit({ ok: true, account_id: accountId, status });
  } catch (e) {
    emit({ ok: false, error: e && e.message ? e.message : String(e) });
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

main();
