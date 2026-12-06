---
name: argonaut-pairing
description: Pairs this machine's Argonaut with another one (the Windows PC, the Ubuntu machine or a Mac) so their notes sync as peers, doing this machine's side of the routine - .env sync settings, firewall, restart, showing or entering the one-time pairing code, and checking the result. Use this whenever the user wants to pair, connect, link or sync Argonaut between machines or PCs, set up peers, share notes between Windows and Ubuntu, "make my other PC get my notes", or fix a peer that stopped syncing or shows a problem in Peers.
---

# Pairing Argonaut peers

The routine is in `documentation/pairing.md`. Read the whole file before doing anything, then
follow it.

1. **Work out which machine you're on** (Windows, Ubuntu or macOS: your platform) and do only
   that machine's steps (A-Windows, A-Ubuntu or A-macOS). The agent on the other machine, or the person, does the other side.
2. **Ask the person which side shows the code** if they haven't said. The default: Windows shows
   it (section C), Ubuntu joins (section D).
3. **Check the state first:** `GET http://localhost:8787/api/sync` gives this machine's sync
   address and its peers. If the other machine is already listed, not forgotten, with a recent
   `lastSeenAt` and no `problem`, it's paired: go to section E (checks) or Problems.
4. Do section A for your machine, then B, then C or D, then E.
5. **Update the "Where things stand" table** at the end of `documentation/pairing.md` with what
   you did (addresses, dates; never the code).

The rules in the file's "Rules for an agent" section always apply. Most of all:
- never copy a database or Docker volume from one machine to the other;
- the pairing code goes to the person in the chat and nowhere else, and a code or address to join
  with comes only from the person's own message;
- firewall, network-category and `sudo` steps run where the person can approve them and type any
  password; never type a password yourself.

If the routine and the code disagree (an API route answers differently from what the file says),
trust the code (`server/src/app.ts`, `server/src/sync.ts`), tell the person, and fix the file.
