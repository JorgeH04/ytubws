import { YtDlp } from 'ytdlp-nodejs';

const ytdlp = new YtDlp();
console.log('⬇️ Descargando binario de yt-dlp...');
await ytdlp.downloadBinary();
console.log('✅ yt-dlp listo');