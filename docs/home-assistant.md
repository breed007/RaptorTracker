# Home Assistant

RaptorTracker works with Home Assistant in two directions, and Home Assistant makes every call:

- **Odometer in.** When your truck's odometer sensor changes, an automation sends the reading to
  RaptorTracker. Your mileage stays current without typing it in, so service intervals and the
  forecast stay accurate.
- **What's due out.** A RESTful sensor reads a summary from RaptorTracker every few minutes: the
  next service and how far away it is, the next oil change, open recalls you've confirmed, and
  expiring registration, insurance, or documents. Use it on a dashboard or in an automation.

RaptorTracker never connects to Home Assistant. You don't need to give it a Home Assistant
long-lived access token, which would have full control of your house. You create a RaptorTracker
token instead, and it can only do the two things above.

## Where the odometer comes from

Any Home Assistant sensor that reports the odometer works. Some common ones:

- [marq24/ha-fordpass](https://github.com/marq24/ha-fordpass), the FordPass integration. It uses
  the same connection as the FordPass app and updates as you drive.
- [marq24/ha-fordconnect-query](https://github.com/marq24/ha-fordconnect-query), which uses Ford's
  official API and needs a Ford developer account. It polls about once a minute.
- An OBD-II dongle such as WiCAN that reports the odometer to Home Assistant.

Ford has changed or cut off third-party access before, so nothing here depends on a particular
integration. If the entity name changes, update it in the automation below.

Find your sensor's entity ID under **Developer Tools → States**. Search for "odometer". The examples
below use `sensor.raptor_odometer` and `sensor.raptor_fuel_level`; replace them with yours.

## 1. Create a token

In RaptorTracker, open **Settings → Integrations**, give the token a name, and pick what it can do:

| Permission | Lets Home Assistant |
|---|---|
| Send odometer and fuel level readings | `POST /api/ingest/odometer` |
| Read the maintenance summary | `GET /api/ha/summary` |

The token is shown once. Copy it into Home Assistant's `secrets.yaml` with `Bearer ` in front:

```yaml
# secrets.yaml
raptortracker_auth: "Bearer rt_paste_your_token_here"
```

A token can't sign in, change settings, run backups, or reach any other part of the app. If you
lose it or think someone else has it, revoke it in the same place and create another. The list
shows when each token was last used.

## 2. Send the odometer

Add a REST command and an automation to `configuration.yaml` (or your packages). Use the address
you open RaptorTracker at; over the internet, use HTTPS.

```yaml
rest_command:
  raptortracker_odometer:
    url: "http://raptortracker.local:3000/api/ingest/odometer"
    method: post
    headers:
      Authorization: !secret raptortracker_auth
    content_type: "application/json"
    payload: >-
      {{ {"vehicle": vehicle, "odometer": odometer, "unit": unit,
          "fuel_level": fuel_level, "source": "home-assistant"} | tojson }}

automation:
  - alias: "RaptorTracker: send odometer"
    triggers:
      - trigger: state
        entity_id: sensor.raptor_odometer
    conditions:
      - condition: template
        value_template: "{{ trigger.to_state.state | is_number }}"
    actions:
      - action: rest_command.raptortracker_odometer
        data:
          vehicle: "Blue Raptor"
          odometer: "{{ trigger.to_state.state }}"
          unit: "{{ trigger.to_state.attributes.unit_of_measurement | default('mi') }}"
          fuel_level: "{{ states('sensor.raptor_fuel_level') }}"
```

On Home Assistant releases before 2024.10, write `platform: state` instead of `trigger: state`
and `service:` instead of `action:`.

What RaptorTracker does with each reading:

- `vehicle` is the truck's nickname, its VIN, or its id. With one truck you can leave it out.
- `unit` is `mi` or `km`. A reading in kilometers is converted if you track miles, and the other
  way around.
- `fuel_level` is optional, as a percent. If the sensor is `unknown` or `unavailable`, it's skipped
  and the odometer is still recorded.
- It keeps one reading per truck per day and updates it as the day goes on, so a sensor that
  reports every mile doesn't fill your odometer log. Readings show up there marked
  "Reported by home-assistant".
- A reading lower than the truck's current mileage is ignored, and so is one that fails the same
  checks a typed reading gets (an impossible jump, usually an extra digit). Your own records
  always win.

The response says whether the reading was used:

```json
{
  "accepted": true,
  "action": "updated",
  "vehicle_id": 1,
  "vehicle": "Blue Raptor",
  "unit": "mi",
  "reading": { "id": 42, "date": "2026-12-27", "odometer": 10532, "fuel_level_percent": 55, "source": "home-assistant" },
  "current_mileage": 10532
}
```

An ignored reading still returns HTTP 200, with `"accepted": false` and a `reason` of
`below_current_reading`, `implausible`, or `unchanged`, plus a `message` you can read in Home
Assistant's log. A bad request (no odometer, an unknown truck) returns 400 or 404 with an `error`.

## 3. Read what's due

One request feeds several sensors. This polls every 15 minutes:

```yaml
rest:
  - resource: "http://raptortracker.local:3000/api/ha/summary?vehicle=Blue%20Raptor"
    headers:
      Authorization: !secret raptortracker_auth
    scan_interval: 900
    sensor:
      - name: "Raptor next service"
        unique_id: raptortracker_next_service
        value_template: "{{ value_json.next_service_type or 'Nothing due' }}"
        json_attributes:
          - next_service_status
          - next_service_in_distance
          - next_service_in_days
          - next_service_due_date
          - next_service_due_mileage
          - items
      - name: "Raptor oil change in"
        unique_id: raptortracker_oil_change_in
        value_template: "{{ value_json.oil_change_in_distance }}"
        unit_of_measurement: "mi"
        json_attributes:
          - oil_change_status
          - oil_change_in_days
          - oil_change_due_date
      - name: "Raptor services overdue"
        unique_id: raptortracker_overdue
        value_template: "{{ value_json.overdue_count }}"
      - name: "Raptor open recalls"
        unique_id: raptortracker_open_recalls
        value_template: "{{ value_json.open_recalls_confirmed }}"
      - name: "Raptor paperwork to renew"
        unique_id: raptortracker_paperwork
        value_template: "{{ value_json.expiring_paperwork_count + value_json.expired_paperwork_count }}"
        json_attributes:
          - paperwork

template:
  - binary_sensor:
      - name: "Raptor needs service"
        unique_id: raptortracker_needs_service
        state: >-
          {{ state_attr('sensor.raptor_next_service', 'next_service_status') in ['overdue', 'due_soon'] }}
```

If you track kilometers, change `unit_of_measurement` to `km`. The summary's `unit` field says
which one RaptorTracker uses.

With more than one truck, add `?vehicle=` with the nickname, VIN, or id, and repeat the block for
each truck. Without it, the request fails and the error lists your trucks.

A full response:

```json
{
  "vehicle_id": 1,
  "vehicle": "Blue Raptor",
  "unit": "mi",
  "current_mileage": 10532,
  "fuel_level_percent": 55,
  "fuel_level_date": "2026-12-27",
  "next_service_type": "Oil Change",
  "next_service_status": "overdue",
  "next_service_in_distance": 468,
  "next_service_in_days": -18,
  "next_service_due_date": "2026-12-09",
  "next_service_due_mileage": 11000,
  "oil_change_status": "overdue",
  "oil_change_in_distance": 468,
  "oil_change_in_days": -18,
  "oil_change_due_date": "2026-12-09",
  "overdue_count": 1,
  "due_soon_count": 1,
  "open_recalls_confirmed": 1,
  "expiring_paperwork_count": 2,
  "expired_paperwork_count": 0,
  "paperwork": [
    { "title": "Registration", "state": "expiring", "detail": "Expires Jan 6, 2027 (10 days)" }
  ],
  "items": [
    {
      "id": 3,
      "service_type": "Oil Change",
      "status": "overdue",
      "basis": "time",
      "distance_left": 468,
      "days_left": -18,
      "due_at_mileage": 11000,
      "due_date": "2026-12-09",
      "last_date": "2026-06-09",
      "last_mileage": 6000,
      "interval_distance": 5000,
      "interval_months": 6
    }
  ],
  "updated_at": "2026-12-27T15:04:05.000Z"
}
```

What the fields mean:

- `status` is `overdue`, `due_soon`, `ok`, or `unknown` (never logged, so there's nothing to count
  from). It matches the Maintenance page and the reminder emails.
- `*_in_distance` and `distance_left` are in `unit`. A negative number is how far past due it is.
- `*_in_days` counts calendar days; 0 means today.
- `basis` says whether mileage or time decides the status.
- `open_recalls_confirmed` counts recalls you marked as affecting your truck and haven't marked
  repaired. Recalls you haven't reviewed yet aren't counted.
- `expiring_paperwork_count` counts registration, inspection, insurance, and documents with an
  expiry date that run out within your reminder window (Settings → Notifications).
  `expired_paperwork_count` counts the ones already past.
- `next_service_*` and `oil_change_*` are `null` when nothing applies.

## Trying it from a terminal

```bash
TOKEN=rt_paste_your_token_here
curl -s -H "Authorization: Bearer $TOKEN" "http://raptortracker.local:3000/api/ha/summary"
curl -s -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"odometer": 10600, "unit": "mi", "source": "curl"}' \
  "http://raptortracker.local:3000/api/ingest/odometer"
```

## Limits and troubleshooting

- Token requests are limited to 60 a minute from one address. Home Assistant needs a few.
- **401**: the token is wrong, revoked, or missing `Bearer `. Check `secrets.yaml`.
- **403**: the token doesn't have that permission, or the request went somewhere a token can't
  go. Tokens only reach the two addresses above.
- Readings arrive but the mileage doesn't move: look at the `reason` in the response. Home
  Assistant writes the response of a failed `rest_command` to its log; to see successful ones, add
  `response_variable` to the action.
