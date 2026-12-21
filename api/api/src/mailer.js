'use strict';
const net = require('node:net');
const tls = require('node:tls');

function smtpConfig() {
  const host = String(process.env.FB_SMTP_HOST || '').trim();
  const port = Number(process.env.FB_SMTP_PORT || 587);
  const user = String(process.env.FB_SMTP_USER || '').trim();
  const pass = String(process.env.FB_SMTP_PASS || '');
  const from = String(process.env.FB_SMTP_FROM || user || 'noreply@futurebridge.local').trim();
  const secure = String(process.env.FB_SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;
  return { host, port, user, pass, from, secure, configured: !!(host && Number.isInteger(port) && port > 0 && port < 65536) };
}

function isSmtpConfigured() {
  return smtpConfig().configured;
}

function readSmtpReply(socket, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => { cleanup(); reject(new Error('SMTP timeout')); }, timeoutMs);
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1] || '';
      if (/^\d{3} /.test(last)) { cleanup(); resolve(buf); }
    };
    const onErr = (err) => { cleanup(); reject(err); };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onErr);
    };
    socket.on('data', onData);
    socket.on('error', onErr);
  });
}

async function sendCmd(socket, line, expectPrefix) {
  socket.write(`${line}\r\n`);
  const reply = await readSmtpReply(socket);
  if (expectPrefix && !reply.startsWith(expectPrefix)) {
    throw new Error(`SMTP rejected "${line.split(' ')[0]}": ${reply.trim().slice(0, 120)}`);
  }
  return reply;
}

async function sendEmail({ to, subject, text }) {
  const cfg = smtpConfig();
  if (!cfg.configured) return { sent: false, reason: 'smtp_not_configured' };
  const recipient = String(to || '').trim();
  if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return { sent: false, reason: 'invalid_recipient' };
  }
  const safeSubject = String(subject || 'FutureBridge Notification').replace(/[\r\n]+/g, ' ').slice(0, 180);
  const safeBody = String(text || '').replace(/\r?\n/g, '\r\n');

  let socket;
  try {
    socket = cfg.secure
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
      : net.connect({ host: cfg.host, port: cfg.port });
    await readSmtpReply(socket);
    await sendCmd(socket, 'EHLO futurebridge.local', '250');

    if (cfg.user && cfg.pass) {
      await sendCmd(socket, 'AUTH LOGIN', '334');
      await sendCmd(socket, Buffer.from(cfg.user, 'utf8').toString('base64'), '334');
      await sendCmd(socket, Buffer.from(cfg.pass, 'utf8').toString('base64'), '235');
    }
    await sendCmd(socket, `MAIL FROM:<${cfg.from}>`, '250');
    await sendCmd(socket, `RCPT TO:<${recipient}>`, '250');
    await sendCmd(socket, 'DATA', '354');
    const msg = [
      `From: FutureBridge <${cfg.from}>`,
      `To: <${recipient}>`,
      `Subject: ${safeSubject}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      safeBody,
      '.'
    ].join('\r\n');
    await sendCmd(socket, msg, '250');
    try { socket.write('QUIT\r\n'); } catch {}
    socket.end();
    return { sent: true };
  } catch (err) {
    try { socket?.destroy(); } catch {}
    console.warn(`[Mailer] Email send failed: ${err.message}`);
    return { sent: false, reason: err.message };
  }
}

module.exports = { isSmtpConfigured, sendEmail };
