// Preloaded into the engine and the publisher of the rehearsal: the account and the computer have
// invented names with the canary mark, so that a search for them means something on any computer
// and no real name is ever in the data.

import { syncBuiltinESMExports } from "node:module";
import os from "node:os";

const real = os.userInfo;
os.userInfo = (...args) => ({ ...real(...args), username: process.env.REHEARSAL_USER });
os.hostname = () => process.env.REHEARSAL_HOST;
syncBuiltinESMExports();
