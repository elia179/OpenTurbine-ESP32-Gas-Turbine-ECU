const http = require('node:http');
async function disconnectDuringBody(url, body) {
  await new Promise((resolve, reject) => {
    const partial = http.request(url, {
      method:'POST',
      headers:{'Content-Type':'application/octet-stream','Content-Length':body.length},
    });
    partial.once('error', error => {
      if (error.code === 'ECONNRESET') resolve();
      else reject(error);
    });
    partial.once('response', response => {
      response.resume();
      reject(new Error(`ECU rejected interrupted test chunk (HTTP ${response.statusCode})`));
    });
    partial.setTimeout(5000, () => partial.destroy(new Error('Timed out sending partial test chunk')));
    partial.write(body.subarray(0, 2048), () => setTimeout(() => partial.destroy(), 350));
  });
}

module.exports = {disconnectDuringBody};
