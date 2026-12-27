import type { Locale } from './messages.ts';

interface Help {
  rules: Array<[heading: string, paragraph: string]>;
  howTo: Array<[heading: string, paragraph: string]>;
}

const HELP: Record<Locale, Help> = {
  'zh-hant': {
    rules: [
      ['攻陷對方城堡', '兩人各守一座城堡。把對方的城防值打至零就贏了。即使對方還沒寫完四個字，也可以攻城。若對方一字未寫，擊中一次就贏！'],
      ['包剪揼決定誰行動', '包贏揼，揼贏剪，剪贏包。每回合只有贏家可以行動一次。平手時雙方都不行動，下一回合再出拳。'],
      ['四個字築城', '你頭四次勝出都要寫一個字，每字增加 1 點城防值。由左至右，上排寫「天下」，下排寫「太平」。寫完四字後，每次勝出可選擇建造、升級或攻擊。'],
      ['預留武器位置', '每人有六個位置，每格可畫一件武器或防具。記得為武器留一格。如果六格全是滿級防具，就可能無法行動。'],
      ['升級和查看耐久', '圓點代表等級，填滿的小方格代表防具剩餘的耐久值。新物件由一級開始，每次升一級，最高三級。武器每升一級增加 1 點傷害，城牆增加 1 點耐久，盾牌增加 2 點耐久。'],
      ['先破防，再攻城', '對方還有城牆或盾牌時，必須先選其中一件攻擊。耐久值降至零，防具就會消失，位置也可再用。清除所有防具後才可直接攻城。'],
      ['大砲和炸彈', '大砲每次只打中一個目標，之後還可再用。炸彈用後會消失，騰出空位。炸毀目標後，剩餘傷害會依次打中其他防具，最後波及城堡。'],
    ],
    howTo: [
      ['建立房間', '在「選單」切換語言。兩人之中只需一人點「建立房間」。請朋友用手機相機掃描 QR 碼，或點「複製連結」傳給朋友。'],
      ['加入房間', '開啟朋友傳來的邀請連結，或點「加入房間」，貼上完整連結再確認。兩人連線後，對局就會自動開始。'],
      ['出拳築城', '點選手勢出拳，雙方選好後就會揭曉結果。贏了就點自己的城堡，或點「寫下」按鈕，逐字寫出「天下太平」。'],
      ['畫上武器或防具', '寫完四字後，再贏一局就能點「建造」。選好要畫的物件，再點自己一方的空位。'],
      ['升級或攻擊', '點「升級」，再點自己的武器或防具。要進攻就點「攻擊」，選自己的大砲或炸彈，再點對方的防具或城堡。'],
      ['更改選擇和查看紀錄', '點下最後一個目標前，可用「返回」重新選擇。點畫面上方的「對戰紀錄」圖示，可重溫雙方的出拳和行動。'],
      ['再來一局或離開', '對局結束後，趁對手還在房間時點「再來一局」。對方點「接受」就會在原房間重新開始。對方婉拒或離開後，可點「新對局」邀請其他朋友。點「離開房間」即可返回主畫面。'],
      ['回報問題', '在「選單」打開「除錯」，點「複製診斷資料」。回報時請附上這份資料，並說明當時的操作。資料不含房間密鑰，請勿附上邀請連結。'],
    ],
  },
  'zh-hans': {
    rules: [
      ['攻陷对方城堡', '两人各守一座城堡。把对方的城防值打到零就赢了。即使对方还没写完四个字，也可以攻城。如果对方一字未写，击中一次就赢！'],
      ['猜拳决定谁行动', '石头胜剪刀，剪刀胜布，布胜石头。每回合只有赢家可以行动一次。平局时双方都不行动，下一回合再出拳。'],
      ['四个字筑城', '你前四次获胜都要写一个字，每字增加 1 点城防值。从左到右，上排写“天下”，下排写“太平”。写完四字后，每次获胜可选择建造、升级或攻击。'],
      ['预留武器位置', '每人有六个位置，每格可画一件武器或防具。记得为武器留一格。如果六格全是满级防具，就可能无法行动。'],
      ['升级和查看耐久', '圆点代表等级，填满的小方格代表防具剩余的耐久值。新物件从一级开始，每次升一级，最高三级。武器每升一级增加 1 点伤害，城墙增加 1 点耐久，盾牌增加 2 点耐久。'],
      ['先破防，再攻城', '对方还有城墙或盾牌时，必须先选其中一件攻击。耐久值降到零，防具就会消失，位置也可再用。清除所有防具后才可直接攻城。'],
      ['火炮和炸弹', '火炮每次只打中一个目标，之后还可再用。炸弹用后会消失，腾出空位。炸毁目标后，剩余伤害会依次打中其他防具，最后波及城堡。'],
    ],
    howTo: [
      ['创建房间', '在“菜单”中切换语言。两人之中只需一人点“创建房间”。请朋友用手机相机扫描二维码，或点“复制链接”发给朋友。'],
      ['加入房间', '打开朋友发来的邀请链接，或点“加入房间”，粘贴完整链接再确认。两人连接后，对局就会自动开始。'],
      ['出拳筑城', '点选手势出拳，双方选好后就会揭晓结果。赢了就点自己的城堡，或点“写下”按钮，逐字写出“天下太平”。'],
      ['画上武器或防具', '写完四字后，再赢一局就能点“建造”。选好要画的物件，再点自己一方的空位。'],
      ['升级或攻击', '点“升级”，再点自己的武器或防具。要进攻就点“攻击”，选自己的火炮或炸弹，再点对方的防具或城堡。'],
      ['更改选择和查看记录', '点下最后一个目标前，可用“返回”重新选择。点画面上方的“对战记录”图标，可回顾双方的出拳和行动。'],
      ['再来一局或离开', '对局结束后，趁对手还在房间时点“再来一局”。对方点“接受”就会在原房间重新开始。对方拒绝或离开后，可点“新对局”邀请其他朋友。点“离开房间”即可返回主界面。'],
      ['反馈问题', '在“菜单”中打开“调试”，点“复制诊断信息”。反馈时请附上这份信息，并说明当时的操作。信息不含房间密钥，请勿附上邀请链接。'],
    ],
  },
  en: {
    rules: [
      ['Take down the rival castle', 'Reduce the other castle to zero HP to win. You can attack an unfinished castle. If your rival hasn’t written a single character, one direct hit wins the game!'],
      ['Win the round', 'Rock beats scissors, scissors beat paper, and paper beats rock. Only the winner takes an action. On a tie, both players skip their actions and throw again.'],
      ['Write four characters', 'On each of your first four wins, write one character to add 1 HP to your castle. Write 天下 across the top and 太平 below, left to right. Each later win lets you build, upgrade or attack once.'],
      ['Save space for a weapon', 'You have six spots, each for one weapon or defense. Keep at least one for a weapon. Filling all six with fully upgraded defenses can leave you with no moves.'],
      ['Read the marks and upgrade', 'Dots show the level. Filled squares show remaining defense HP. Pieces start at level 1 and upgrade one level at a time to level 3. Each upgrade adds 1 damage to a weapon, 1 HP to a wall or 2 HP to a shield.'],
      ['Break through defenses', 'If your rival has walls or shields, choose one of them to attack. At zero HP it disappears, freeing its spot. Clear all defenses before targeting the castle directly.'],
      ['Cannons and bombs', 'A cannon hits one target and stays on the board. A bomb frees its spot after one attack. Any excess blast damage carries over to the remaining defenses, then to the castle.'],
    ],
    howTo: [
      ['Create a room', 'Choose your language in Menu. Only one player needs to tap Create room. Have your friend scan the QR code with their phone camera, or tap Copy link and send them the invite.'],
      ['Join a room', 'Open the invite link or tap Join room, paste the full link and confirm. The game starts automatically when both players connect.'],
      ['Pick a move and write', 'Tap a hand sign. Both moves appear once you’ve each chosen. When you win, tap your castle or the Write button to add the next character of 天下太平.'],
      ['Draw a piece', 'After writing all four characters, win another round and tap Build. Choose a weapon or defense, then tap an empty spot on your side.'],
      ['Upgrade or attack', 'Tap Upgrade, then tap one of your pieces. To attack, tap Attack, pick your cannon or bomb, then tap a rival defense or the castle.'],
      ['Change your mind or review a move', 'Use Back to change your selection before the final tap. Tap the Battle log icon at the top to review both players’ moves and actions.'],
      ['Play again or leave', 'After a match, tap Play again while your opponent is still here. If they tap Accept, you both start over in the same room. If they decline or leave, tap New game to invite someone else. Tap Leave room to return home.'],
      ['Report a problem', 'Open Menu, choose Debug and tap Copy diagnostics. Include the report and what you were doing when the issue occurred. The report omits the room key. Keep the invite link private.'],
    ],
  },
};

export function getHelp(locale: Locale): Help {
  return HELP[locale];
}
