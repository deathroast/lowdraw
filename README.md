# LowDraw

Private Badugi and 2-7 Triple Draw tables for you and your friends, laid out like PokerNow: the host creates a table, sends the link, approves seat requests, and everyone plays in the browser. No accounts.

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

## How a game works

- Create a game, pick Badugi, 2-7 Triple Draw, or both rotating each orbit, and set the blinds.
- Take a seat yourself (hosts are approved instantly), then hit **Copy invite link** and send it out.
- Friends click an empty seat, enter a name and buy-in, and you approve them from **Host**.
- Press **Start game**. Hands deal automatically until you pause.

The host can change the game, blinds and turn timer between hands, set a player's stack, approve add-ons, and remove players. The **Ledger** tracks buy-ins, cash-outs and net results for settling up.

## Rules implemented

- Fixed limit: bets are one big blind before and after the first draw, two big blinds after the second and third. Four bets per round (bet plus three raises); uncapped when only two players remain.
- Heads-up, the button posts the small blind and acts first before the first draw and last after it.
- Three draws. If the deck runs out, the discards are reshuffled (never including the current player's own discards).
- Badugi: four cards; best hand has four different suits and four different ranks, aces low; more cards beats fewer.
- 2-7: five cards; lowest hand wins; aces are high; straights and flushes count; A-2-3-4-5 is not a straight.
- Side pots, split pots, and odd chips to the first winner left of the button.
- All-in players still draw. An all-in raise smaller than a full bet doesn't reopen raising for players who already acted.

The server shuffles and deals, and each browser only ever receives its own cards until showdown, so nobody can peek using developer tools.

## Tests

`npm test` runs six bot players through 200 hands and checks that chips are never created or lost and that no hidden cards leak.
