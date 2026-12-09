/**
 * Firmware upload settings.
 *
 * `publicKeyPem` is Fenwright's intake public key: safe to publish, it can only
 * encrypt. Generate the pair with `fenwright-watch intake keygen`, paste the
 * public key here, and keep the private key off this machine's synced folders.
 * While it is empty, the upload page says uploads are not set up yet.
 */
export const intake = {
  publicKeyPem: "-----BEGIN PUBLIC KEY-----\r\nMIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEA1GKGRzQgoXW/857kJlNP\r\nQK35wEjSaqr3TazxA3FP6OqtHmV3JhiNPKC2MUxiw7bB414wTJzWF/ZaMjgP7mcL\r\nBWjtlzRwncmOriXl+Zt5UZpfmOSF1boHdMTzYRgrh7eCvy93pMHDiGkhw9UV/1O0\r\n1xi2k0wEbXJGfvKOvZnf9BVRYPnSCdmDLo0zqoqe84g+cw2lq5SfafogyQy4j5Tg\r\nPmGvmpcDYu7DsOHtQQuqS2+PIu1LmDG7j1VaNUrnk+eDCDqXfIyWlULtYOXj7wJT\r\nsetGHBjt8vXeokwVr2FOoc3OwTs3Qc1n9Q/MdTok8LOHTC0mTfu8vJ2kaNOL0xeT\r\nER59lGBfkO70ArsRKDck950N9rTyHAG/ZK/pAWnE8ndxVzts+0GMQlKA0iUzC4tv\r\nxQY2uib6enUwgx+Ia7vRsi7DHBok/7bzj7pspnUCPbroXsCJxvAWNWG8s5l5zF40\r\n6H+wDG8zq3ryuL60fEsjq0AvSqsSDG5JqMIQmVr5nmEYW7de2fRNdu4MTQINWbLr\r\nxagAIHw/cwflIDrH8mRPRFSzDvsk+1lDEJMXEQoxfDH4NMPyoSSpRQ+rKb8bKvJC\r\nuRwzlC+reoLj46iw1HXoBee9lZJcvaggixWhjOcjqjV365ugUGFIVyQEpfeb4uew\r\n3y9RDcMwPkfIFt3IsXT+/7cCAwEAAQ==\r\n-----END PUBLIC KEY-----\r\n",
  /** Largest file a prospect can send. Encryption happens in browser memory. */
  maxFileBytes: 300 * 1024 * 1024,
  /** How long an upload link works for, by default (days). */
  defaultLinkDays: 14,
};
