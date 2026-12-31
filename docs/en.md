# Szczecin Transit

The **next bus and tram departures** in real time and the **status of the
tram and bus network** near your home in Szczecin (Poland), in Gladys.

Unofficial integration: it is not affiliated with, nor endorsed by, Zarząd
Dróg i Transportu Miejskiego w Szczecinie (ZDiTM), the City of Szczecin or the
companies that run the vehicles. It carries no logo, and its names do not use
these brands (devices start with **Szczecin –**).

It was tested against the live open data, never in a real home: tell us on
the Gladys forum how it behaves for you.

## Get started in 3 steps

No technical knowledge is needed: there is **no account to create, no key**.

1. **Check the address of your house in Gladys**: _Settings → Houses_. The
   house must have a position on the map. The integration uses it to find the
   stops near you. The position stays in your Gladys.
2. **Install the integration** from the integration catalog, and accept the
   access to the house location. Open its configuration page and press
   **Save**, without filling anything in.
3. Open the **Discover** tab of the integration. The 3 stops closest to your
   home are offered there, with the direction of their lines, e.g. "Szczecin –
   Plac Rodła (107 → Police Rynek)", as well as the **Szczecin – Network**
   device. Press **Add** on each one you want.

That's it. You now get the **next departures** at each stop and the status of
the trams and of the buses.

The message at the top of the configuration page tells you what to do next.
You can rename the devices freely in Gladys.

### Showing the departures on the dashboard

1. Open the dashboard, then press **Edit**.
2. Add a widget and choose **Szczecin departures**.
3. Choose the stop, then save.

The **Szczecin network status** widget is added the same way.

Departures tracked in real time are green, orange when they are late.
Scheduled times carry a **~** and are grey: "~12 min" means "scheduled in 12
minutes".

### Trips on demand

A few buses (lines **904** and **908** at the end of December 2026) only run
when a rider ordered the trip by phone from the operator. They are shown with
the mention **on demand, to book** in the summary of the stop and in the
widget. The integration cannot know whether somebody ordered them: so they
count neither in **Next departure**, **Departure 2**…, nor in the minutes given
to the scenes, and they start no scene. The open data gives neither the number
to call nor how long ahead: look for "Transport on demand" on the website of
the operator.

## Watching other stops (work, school…)

1. At the bottom of the configuration page, press **Find a stop**. Type the
   name of the stop, e.g. "Plac Rodła" or "brama portowa" (the Polish letters
   are optional).
2. The answer lists the stops with their number and the direction of their
   lines, e.g. `11511 — Plac Rodła (107 → Police Rynek)`.
3. Copy the number (`11511`) in **Stops**, save, then add the stop in the
   **Discover** tab.

The 5-digit number is also written on the sign of the stop. The stops of one
name are its directions and platforms: pick the one you board at.

### Going further

The **Stops** field accepts several numbers separated by commas, a line filter
after `@` and a name after `:`.

| Entry                  | Meaning                             |
| ---------------------- | ----------------------------------- |
| `11511`                | every line calling at stop 11511    |
| `20111@8`              | line 8 only                         |
| `20111@8\|10`          | lines 8 and 10                      |
| `20111@8:Tram to work` | line 8, displayed as "Tram to work" |

## What each device holds

**Stop:**

- **Next departure**, **Departure 2**…: the minutes to wait. 999 means no
  departure in the next 22 hours (trips on demand not counted), or no data
  right now.
- **Next departure route**…: the line ("3", "75").
- **Next departures**: a summary, e.g. `75 3 min · 107 ~11 min`, or
  `904 ~8 min (on demand, to book)`.
- **Stop message**: what the operator writes on the sign of the stop (a
  detour, a closed street), in Polish. Empty most of the time.

**Network:** for the **trams** and for the **buses**, a **status** (`Normal`,
`Disrupted`, `Notice` or `Unknown`) and the **message** of the alerts, with the
numbers of the lines in front. The operator writes it in Polish and often in
English: with Gladys in French, the English text is shown.

No service, reduced service, major delays or a severe alert are a disruption;
any other announcement (a detour, a moved stop) is a notice. An alert only
about stops or single trips (even when it names their line), or about trains
(SKM), is a notice. An alert that names no line counts for both the trams and the buses.
Accessibility alerts are left out.

The status comes from the alerts of the operator alone. Withdrawn trips are not
always in them: on 30 December 2026 its website listed 11 of them while its
alerts said nothing. So `Normal` means "no alert", not "every departure runs".

## Where the data comes from

- **Departures**: the open departure boards of the city, one read per stop
  and per interval (a minute by default, 30 seconds at the shortest). The
  servers accept 100 requests a minute from one home: with more than 25
  stops the interval gets longer by itself, to stay at half of that.
- **Lines that come rarely**: the board of a busy stop only covers the next
  half hour or hour. When the line you want is not on it, the integration
  reads the departures of the next 22 hours, every 15 minutes. A time taken
  from there may be up to 15 minutes old. When the board of the stop
  contradicts it in the meantime (a late bus), the 22 hours are read again,
  every 2 minutes at most; while they cannot be, the bus stays on screen with a
  **~**, at the earliest time still possible.
- **Network status**: the open service alerts, every 5 minutes by default
  (60 seconds at the shortest).

A departure whose announced delay makes no sense (more than 2 hours late, or
15 minutes early) shows its scheduled time. Departures announced as canceled
are left out.

Some trips stop short of the usual terminus. The widget shows where they really
go, which the scenes also receive (**Direction**); the summary only gives the
line, and the note of the operator ("only as far as…") is not shown.

When a server is overloaded, does not answer or no longer knows an address, the integration
leaves it alone for a minute, then 2, 4… up to 6 hours, or as long as the server asks. When
only the read of the 22 hours fails, it alone waits: the next departures keep coming. One
failed read changes nothing on the devices; after about 3 minutes (3 failed reads in a row at
least), they show 999, `Unknown` and “No data right now” until the next good read, and the
status line of the integration says why. Trams or buses disrupted or back to normal meanwhile
start their scenes at that read. After more than 5 minutes, “Departure approaching” does not
announce late the thresholds crossed meanwhile.

## Scenes

**Triggers:**

- **Departure approaching**: a departure gets under 1, 2, 3, 5, 10 or 15
  minutes. Example: "when the 75 is 5 minutes away, turn the hall light on".
  - By default, only the departures **tracked live** count. A scheduled time
    ("~") does not say whether the bus is late, nor whether it is coming. To
    include them, choose "Also scheduled, not tracked" in **Departures that
    count**.
  - The tracking of a bus may stop on its approach, even when it is on time.
    With "Tracked live only", the scene then does not start, unless the tracking
    resumes. With "Also scheduled, not tracked", it starts at the scheduled
    time, unless the bus was more than 2 minutes late or early when last
    tracked: the scheduled time would be wrong.
  - Each mark fires once per trip, even when the announced time goes up then
    down again. A restart of the integration forgets what was sent. If Gladys
    refuses the event or cannot be reached, it is sent once more, at the next
    read, if it still holds: not for a bus that has left, got further away
    again, or is already under a lower mark. If the answer of Gladys is lost, it
    is not sent again: the scene may have started.
  - A trip on demand starts nothing.
  - The scene receives the line, the direction, the minutes and **Tracked or
    scheduled** ("tracked live" or "scheduled, not tracked"), to put in a
    message.
- **Network status changed**: the trams or the buses are disrupted, get back
  to normal, or receive a notice. Example: "if the trams are disrupted, send
  me a message".

**Actions:**

- **Read the next departures**: e.g. a message every morning "Your 75 comes
  in {{minutes}} minutes ({{timing}})". Without a certain departure, the
  minutes are empty and the number of departures is 0; the board still names
  the trips on demand.
- **Read the network status**: returns the status of the trams or of the
  buses, the alert message and `normal` (true or false).

## Troubleshooting

| Message or symptom                                | What to do                                                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| "set the address of your house"                   | _Settings → Houses_: place the house on the map, then save the configuration of the integration again.       |
| "Gladys did not share the location of your house" | Reinstall the integration and accept the location access, or type stop numbers.                              |
| "No Szczecin stop within 600 m of your house"     | Type the stop numbers yourself, with the help of **Find a stop**.                                            |
| "Stop … does not exist"                           | Check the number with **Find a stop**: 5 digits. The operator may renumber a stop.                           |
| "The Szczecin open data did not answer well…"     | Nothing to do: the integration tries again by itself, after 1 minute then later and later (6 hours at most). |
| "… dated … in the future: check the clock"        | The clock of the machine running Gladys is late: set it to network time.                                     |
| "First reading… under way"                        | Wait for the first answer of the server, usually a few seconds, longer when it is down.                      |
| A stop stays at 999                               | No certain departure in the next 22 hours, or a line filter matching no line of the stop.                    |
| A line that calls there is missing                | The board of the operator omits it when its terminus is just after, at the same place (58, 59 at 11511).     |

## Privacy, data and licences

- The house location is only used to look the nearby stops up, in the stop
  list shipped with the integration: it is sent nowhere. The numbers of the
  stops you watch are sent to the open data server, to read their boards.
- Data: **Source: ZDiTM Szczecin (CC0 1.0)**, from the
  [open data page](https://www.zditm.szczecin.pl/en/zditm/for-developers) of
  the city's roads and transport authority, under
  [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The data
  comes without any guarantee.
- ZDiTM and its logo are or may be names and trademarks of their owners; this
  integration is unofficial and uses no logo.
- Integration code: Apache 2.0 licence.
