import type { NextApiRequest, NextApiResponse } from 'next';
import { proxyNodeRequest } from '../../lib/api-proxy';

export const config = {
  api: {
    bodyParser: false,
    responseLimit: false,
  },
};

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  return proxyNodeRequest(req, res);
}
