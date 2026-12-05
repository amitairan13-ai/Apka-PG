// Where ID photo bytes live. With R2 settings: a private Cloudflare R2 bucket (S3 API, signed
// requests — never a public link). Without: inside the database row itself.
import { AwsClient } from 'aws4fetch';

export function createStorage(config) {
  if (!config.r2) {
    return {
      kind: 'db',
      async put(_key, bytes) {
        return { storage: 'db', storage_key: null, data: bytes };
      },
      async get(row) {
        return row.data;
      },
    };
  }
  const { endpoint, bucket, accessKeyId, secretAccessKey } = config.r2;
  const aws = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto' });
  const url = (key) =>
    `${endpoint.replace(/\/$/, '')}/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  return {
    kind: 'r2',
    async put(key, bytes, contentType) {
      const res = await aws.fetch(url(key), {
        method: 'PUT',
        body: bytes,
        headers: { 'Content-Type': contentType },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`R2 upload failed with ${res.status}`);
      return { storage: 'r2', storage_key: key, data: null };
    },
    async get(row) {
      const res = await aws.fetch(url(row.storage_key), { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`R2 download failed with ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
