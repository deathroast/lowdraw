# LowDraw

Private mixed-game poker tables for you and your friends, laid out like PokerNow: the host creates a table, sends the link, approves seat requests, and everyone plays in the browser. No accounts.

## Run it on your own computer

```
npm install
npm start
```

Open http://localhost:3000. To let friends in from elsewhere, either deploy it (below) or expose your local copy with a tunnel such as `npx localtunnel --port 3000` or ngrok.

## Put it online (Render, free)

1. Make a new GitHub repository and push this folder to it.
2. On render.com, choose New > Blueprint and pick the repository. `render.yaml` sets everything up.
3. When it finishes, Render gives you a URL like `https://lowdraw-xxxx.onrender.com`. That's your site.

Free Render services go to sleep after about 15 minutes without visitors and take 30 to 60 seconds to wake up. Games live in memory, so a sleep or redeploy clears open tables (the ledger included). Screenshot the ledger before you wrap up a session, or use a paid instance if you want it always on.

## Games (48)

| Group | Games |
|---|---|
| Triple draw | Badugi, 2-7 Triple Draw, A-5 Triple Draw, Badeucy, Badacey, Hidugi, Badugi Hi-Lo (house game), Archie |
| Single draw | Five Card Draw, 2-7 Single Draw, A-5 Single Draw, Single Draw Badugi, Single Draw Badeucy, Single Draw Badacey |
| Stud | Seven Card Stud, Stud Hi-Lo (8 or better), Stud Hi-Lo (no qualifier), Razz, Stud 2-7, Razzdugi, 2-7 Razzdugi, Archie Stud, Five Card Stud, Five Card Stud Hi-Lo |
| Hold'em | Hold'em, Hold'em Hi-Lo, Short Deck, Pineapple, Crazy Pineapple, Lazy Pineapple, Irish, 2-7 Hold'em, Razz Hold'em |
| Omaha | Omaha, Omaha Hi-Lo, 5-Card Omaha, Big O, 6-Card Omaha, 6-Card Omaha Hi-Lo, Courchevel, Courchevel Hi-Lo |
| Double board | Double Board Omaha, Double Board 5-Card Omaha, Double Board Hold'em |
| Drawmaha | Drawmaha, Drawmaha 2-7, Drawmaha A-5, Dramadugi |

Every game can be set to limit, pot limit, no limit, or capped pot limit / no limit (each player can put in at most the cap per hand, 40 big blinds by default) in the host panel. Game menus list the classic 10-game mix first (Limit Hold'em, Limit Omaha Hi-Lo, Razz, Seven Card Stud, Stud Hi-Lo, No-Limit Hold'em, Pot-Limit Omaha, No-Limit 2-7 Single Draw, Limit 2-7 Triple Draw, Limit Badugi), then every game by variant. Hover a game name, or check Options at the table, for a one-line description of its rules.

## Choosing the game

- **Same game every hand.**
- **Loser's choice:** after each hand, the player who lost the most chips in that hand gets a **Pick next game** button. The finished hand stays on the table until they press it and choose a game and betting structure from a searchable list (30 seconds by default, then it repeats the last game). Ties go to whoever put more in.
- **Rotation:** the host ticks a list of games (there's a one-click 10-Game button), and the table moves to the next one after each orbit.

## How a game works

- Create a game, take a seat (hosts are approved instantly), then hit **Copy invite link** and send it out.
- Friends click an empty seat, enter a name and buy-in, and you approve them from **Host**.
- Press **Start game**. Hands deal automatically until you pause.

The table shows each street's action so far in the middle of the felt, along with the board, the pot and each player's draw counts. The host can change games, structures, blinds, stud ante and bring-in, the turn timer and the pick timer between hands; set stacks; approve add-ons; and remove players. The **Ledger** tracks buy-ins, cash-outs and net results. After every hand, anyone who was dealt in (won, lost or folded) can press **Show hand** to turn their cards face up for the table. **Show BB** in the top bar (or Options) switches your own view between chips and big blinds.

## Rules implemented

- Limit: bets are one big blind on early streets and two on later ones (draw games switch after the second draw, or after the draw in single draw; stud on 5th street; Omaha and Drawmaha on the turn). Four bets per round, uncapped heads-up.
- Pot limit and no limit: minimum raise is the previous raise (at least a big blind); pot-limit maximum is a pot-sized raise.
- An all-in raise smaller than a full raise doesn't reopen raising for players who already acted.
- Stud: everyone antes; the lowest upcard brings in for Seven Card Stud (suits rank clubs, diamonds, hearts, spades), the highest upcard in Razz (aces low) and Stud 2-7 (aces high). The bring-in can complete instead. After 3rd street, the best showing hand acts first. If the deck runs short on 7th street, one community card is dealt.
- Omaha: exactly two hole cards and three board cards. Hi-lo games use an 8-or-better A-5 low; if nobody qualifies, the high hand scoops. Six-card Omaha with eight players falls back to five-card, since the deck can't cover it.
- Drawmaha: five cards, betting, flop, betting, one draw, turn, betting, river, betting. Half the pot goes to the best Omaha high hand, half to the best five-card hand made from hole cards alone (high, or 2-7 in Drawmaha 2-7).
- Badugi: best four-card hand with different suits and ranks, aces low. 2-7: lowest hand wins, aces high, straights and flushes count. A-5: aces low, straights and flushes ignored.
- Archie (draw and stud): high needs a pair of 9s or better, low needs an A-5 six-low or better; if nobody qualifies either way, the best high hand takes the pot.
- Hidugi: the highest badugi wins (K-Q-J-T rainbow); aces low.
- Short Deck: 36 cards, Triton rules (flush beats full house, trips beat a straight, A-6-7-8-9 is a straight).
- Pineapple discards one card after preflop betting, Crazy Pineapple one after the flop betting, Irish two after the flop betting. Courchevel turns up the first flop card before preflop betting.
- Double board games pay each board half the pot. Razzdugi and 2-7 Razzdugi score the badugi half from any four of your seven cards.
- Draws reshuffle the discards when the deck runs out (never including the current player's own discards). All-in players still draw.
- Side pots, split pots, and odd chips to the high half and then the first winner left of the button.

The server shuffles and deals, and each browser only ever receives its own cards and other players' face-up cards until showdown.

## Tests

`npm test` checks the hand evaluators, then runs six bot players through 150 hands rotating through every game. `test/matrix.sh` plays every game in all three betting structures. Both verify that chips are never created or lost, no card is ever duplicated, and no hidden card reaches another player.
