# Schedules

Open `/console` and choose **Schedules**, or run `bitcadence schedule` in a
terminal. Both show each schedule as a sentence, such as **Every weekday at
2:00 AM**, with when it runs next and an On/Off switch. No file is ever shown.

## Add one

Pick what should run, how often (Every day, Every weekday, Certain days, Every
hour) and the time. The browser's **Time zone (IANA)** starts with its detected zone and is editable. Review the validated zone and next occurrence including date/offset; Save stays disabled until the current choices have a valid matching preview. Unknown zones change nothing. For example, choose `America/New_York` or `UTC`.

Existing schedules are not migrated by this form. Legacy clients/CLI defaults and Ask repeat retain their existing server-default path; inspect the saved zone and next run on remote gateways. This uses the existing scheduler, including its existing DST behavior.

```
bitcadence schedule
bitcadence schedule add
bitcadence schedule add --what "Nightly dependency audit" --when "every weekday at 2 AM"
bitcadence schedule off "Nightly dependency"
bitcadence schedule on "Nightly dependency"
```

`--when` takes plain words: `every day at 7 am`, `every weekday at 2 AM`,
`every Monday, Wednesday and Friday at 9:15 pm`, `every hour`. A time without AM
or PM is asked about, not guessed. Words that cannot be understood get one
sentence back and nothing is saved:

```
I didn't understand "every second tuesday". Try "every weekday at 2 AM".
```

`--yes` saves without asking.

When `bitcadence schedule enable` re-enables a paused cron schedule, it records the current
UTC time as `enabled_at` in the schedules file. The schedule resumes at the next occurrence
after that time and preserves its run history.

## What is behind it

The choices are written to `~/.mco/schedules.yaml`, the same file the original
`mco schedule` commands use (`init`, `list`, `enable`, `disable`, `reset`, `tick`,
`run` all still work). A new schedule is appended as text, so comments in a file
you edited by hand are kept, and the result is read back before it is saved. Only
things already defined as work to run can be scheduled; open-a-page and
open-an-app entries are not offered.

The console uses `GET /api/schedules`, `POST /api/schedules/preview`, `POST
/api/schedules` and `POST /api/schedules/{id}/enabled`. Reading needs `jobs:read`;
adding or switching one needs `agents:manage`.


## Calendar and importing schedules

Open **Schedules** in the connected web console. The **Calendar** appears above the schedule
cards. Use **Previous week** or **Next week** to browse UTC weeks. Entries include the
scheduled time in UTC and, when different, the schedule's local time. The calendar projects
occurrences from the current configuration and recorded loop bounds. It does not report
past execution, and active work or a queue becoming empty can affect future runs.
Clients can read the same projection with **GET /api/schedules/calendar** using **jobs:read**.

To import an existing BitCadence YAML file, preview it first:

    bitcadence schedule import export.yaml --role-map legacy-reviewer=reviewer

Repeat **--role-map OLD=NEW** for each role to change. The mapping applies to job targets,
escalation roles and loop queue checks. Update pinned instances in the source before changing
their roles. Add **--apply** to write new entries. An identical rerun changes nothing and
a conflicting name stops the entire import. Import changes configuration only.

Cron times use the configured IANA time zone. A time in a spring-forward gap moves forward
by the size of the gap. During fall-back, a repeated wall time fires once at its first
occurrence. If two entries in one cron expression resolve to the same instant, it fires once.
