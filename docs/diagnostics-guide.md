# Clients and bots: the lead's guide

How to set up a client's automations in AiMS HQ: the tasks being automated, the bots doing them, the people who see their dashboard, and their proposals. This guide is for the person running it and is not served in the app: nothing about this module goes into Aimee's help or the `?` widget (Jason, 2026-10-29).

The diagnostic engagement (pre-flight, kickoff, build, the readout and Across clients) was removed on 2026-11-30. Each client's diagnostic tasks moved to **What we're automating** first. The old diagnostic data is kept in the database, unused.

The pages are on no menu. Go to `/diagnostics`, which opens on **Clients**. **Clients** and **Bots** at the top switch between them.

## Add a client

On **Clients**, select **Add a client** and fill in the business, the owner, its size and where it is. A client here is not a company on AiMS HQ. **Edit** on the client's page changes the details. **Archive** puts a client away without deleting anything, and **Restore** brings it back.

## What we're automating

A client's page lists the work that could be automated for them under **What we're automating**. Each task has who does it now, a category, the **hours saved a week** automating it would give, a status (**Requirements**, **Building** or **Deployed**) and the bots doing it. The tiles above the list add up the hours a week at each status, and the buttons filter the list by status.

Add a task in the line at the foot of the list: its name, its hours saved a week and its status, then **Add**. Select a task to change any of it, choose the bots that do it, or remove it. Drag the ⠿ handle to reorder the list.

Setting a task to **Deployed** starts it counting on the owner's dashboard from today. To start it from an earlier day, set **Saving time since** in its drawer. Moving it back to Building or Requirements stops it counting.

Tasks you entered on a client's diagnostics before 30 November 2026 were copied here at Requirements, with their hours a week.

## Bots

Most automations are built as Grok Bots. Under **Bots** on the client's page, select **Add a bot** and fill in:

- **Bot code**: the name the bot reports by, such as `northline-invoice-match`. It says which bot and which client.
- **Should run at least once every**: a day, a week, a month or a quarter. A bot that runs whenever someone plugs in a laptop at the office is a week; a quarterly data pull is a quarter.
- **Dollars per hour saved** and the currency.
- **Tasks it does**: tick each one. A bot can do several tasks, and a task can have several bots. You can also tick a task's bots from the task's drawer.

The Grok Bot reports each run to AiMS HQ with the `record_bot_run` tool, connected to AiMS HQ through AI apps and signed in as the client's automation account (below): the bot code, whether it worked or failed, and for a failure one line on why. Only system admins see why a run failed.

A bot is **Late** when it hasn't run for one and a half of its intervals, **Stopped** after two and a half, and **Needs attention** when its last run failed. Until a task it does is deployed, it's **Not live yet**. **Bots**, at the top of the Clients page, lists every client's bots with the ones needing a look first. When a bot changes to or from one of those, AiMS HQ sends a webhook to the Bot Management Grok Bot; `list_bot_problems` gives the same list when no alert came.

## How time saved is counted

A deployed task saves its hours a week from the day it was deployed, counted day by day. A day counts while one of the task's bots is running, that is, while it isn't Stopped. A deployed task with no bot counts every day. How often a bot runs doesn't change the total: the task's agreed hours are what count.

The money is those hours times the bot's dollars per hour. When several bots do one task, their rates are averaged.

## Automation accounts

A client's bots connect to AiMS HQ with an automation account, not with your own sign-in. Have the client create one Gmail address that you both use for Grok. On the client's page, under **Automation account**, enter a name and that address and select **Send invite**, then set its password from the invite. In Grok, add AiMS HQ as a connector and sign in with that account when it asks.

It sees three tools: report a run, list bots and list bot problems, all for that client's bots only. Another client's bot code answers as unknown. It can't read any company or open any page in AiMS HQ; signed in, it only ever sees a page saying it's an automation account. Every run records the account that reported it.

Your Bot Management bot gets its own account under **Management account** on **Bots**. It lists every client's bots and their problems and can't report a run.

Anyone with the Gmail login can open the Grok bots, see why a run failed, and report a run. **Remove access** deletes the account, and every connection signed in with it stops working; its runs stay.

## People who can sign in

The people at a client can sign in and see their own dashboard: the hours saved so far and what that time is worth, the hours a week being saved now, the climb week by week, where the time comes from, and what's coming next. They never see why a run failed or a bot's code. On the client's page, under **People who can sign in**, enter a name and email and select **Send invite**. They get the usual AiMS HQ invite, set a password, and from then on land on their dashboard at the usual address. They see nothing else in AiMS HQ. Each person shows a status: **Active** once they have signed in, **Invited** while their link is good, **Invite expired** once the link is a day old, or **Not invited**. Select **Resend invite** to send a fresh link, for example when an invite has expired or someone has forgotten their password. **Remove access** deletes their account.

## Seeing their portal

On the client's page, select **See their portal**. It opens their dashboard as their logins see it, with a strip across the top saying it's a preview. Proposal links open your own pages, so nothing there signs or changes anything for them. **Back to the client** returns you to their page.

Below their time saved, **Bot health** lists each of their bots, the ones needing a look first: its status, the tasks it does, when it first ran, when it last ran and its runs this week. It never says why a run failed. **First ran** is the day of its first recorded run, or an earlier day set for a bot that was running before it reported to AiMS HQ.

## Proposals

On the client's page, under **Proposals**, select **New proposal**. It starts a Capacity Unlocking Engagement from the template, with the client's owner and your name filled in, and the plan's three stages (The work, Deployment, Support) already written. Each section has its own editor and saves when you click away. Fill in every bracketed placeholder, such as the investment and the term: until they are gone, the proposal can't be published.

The owner signs with the login for the owner email on the client, so add that email under Details and invite the same email under **People who can sign in** first. The Proposals card tells you when either is missing.

To publish, type your name, tick that you are signing for AiMS Institute, and select **Sign and publish**. That is your signature, and the version locks. The owner sees **Ready for your signature** at the top of their dashboard when they sign in, reads the proposal, and signs it by typing their name. You can also copy the link from the proposal's page and send it. Either of you can download the PDF, which carries both signatures and the signing record (each name, the time, the IP address and the version's fingerprint).

To change a published proposal, select **Make version 2 to change it**. When you sign and publish the new version, it replaces the old one, and the owner signs again. A draft can be deleted; a published version can't.

## Who sees what

Only system admins on AiMS HQ can open these pages. The people you add under **People who can sign in** see their own dashboard and nothing else. An automation account reaches its own bots through the connector and nothing else.
