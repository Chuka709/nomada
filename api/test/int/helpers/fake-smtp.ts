import { createServer as createTcp, type Server as TcpServer } from 'node:net';

/** Хамгийн бага SMTP: и-мэйлийг base64/QP задлалгүй түүхийгээр нь хадгална. */
export function fakeSmtp(mails: string[]): TcpServer {
  return createTcp((sock) => {
    let data: string | null = null;
    let buf = '';
    sock.on('error', () => undefined);
    sock.write('220 fake\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let at: number;
      while ((at = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, at);
        buf = buf.slice(at + 2);
        if (data !== null) {
          if (line === '.') {
            mails.push(data);
            data = null;
            sock.write('250 ok\r\n');
          } else data += `${line}\n`;
        } else if (/^DATA/i.test(line)) {
          data = '';
          sock.write('354 go\r\n');
        } else if (/^QUIT/i.test(line)) sock.end('221 bye\r\n');
        else if (/^RCPT TO:<rejected@/i.test(line)) sock.write('550 no such user\r\n');
        else sock.write('250 ok\r\n');
      }
    });
  });
}
