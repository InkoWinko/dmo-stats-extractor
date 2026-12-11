import { EvSeq } from "./ev-seq.js";
export const gunNames = ['FIST', 'SG', 'CG', 'RL', 'RIFLE', 'GL', 'PISTOL'];
export const modeName = [
    "ffa",
    "coop edit",
    "teamplay",
    "instagib",
    "insta team",
    "efficiency",
    "effic team",
    "tactics",
    "tac team",
    "capture",
    "regen capture",
    "ctf",
    "insta ctf",
    "protect",
    "insta protect",
    "hold",
    "insta hold",
    "effic ctf",
    "effic protect",
    "effic hold",
    "collect",
    "insta collect",
    "effic collect",
];
export class CnData {
    ping = new EvSeq();
    pos = new EvSeq();
    game = [];
    frags = 0;
    score = 0;
    names = [];
    teams = [];
}
export class TeamInfo {
    frags = 0;
    players = new Set();
    score = 0;
}
export class GameMeta {
    maxTs = 0;
    map = '';
    mode = '';
    filename = '';
    teams = new Map();
}
//# sourceMappingURL=types.js.map