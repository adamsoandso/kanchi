"""Fetch a city's everyday essentials from OpenStreetMap (Overpass) into a small JSON file.

Output: maps/<city>-essentials.json = {"v": 1, "at": ISO, "items": [[lat, lng, kind, name], ...]}
kinds: konbini (with chain in name), atm, locker, drugstore, toilet
"""
import json, sys, time, urllib.request, urllib.parse
from datetime import datetime, timezone

city = sys.argv[1]
c = json.load(open('scripts/cities.json'))[city]
w, s, e, n = c['bbox']
bb = f"{s},{w},{n},{e}"
q = f"""[out:json][timeout:180];
(
  nwr["shop"="convenience"]({bb});
  nwr["amenity"="atm"]({bb});
  nwr["amenity"="locker"]({bb});
  nwr["amenity"="luggage_locker"]({bb});
  nwr["shop"="chemist"]({bb});
  nwr["amenity"="pharmacy"]({bb});
  nwr["amenity"="toilets"]({bb});
);
out center tags;"""
for attempt in range(4):
    try:
        req = urllib.request.Request('https://overpass-api.de/api/interpreter', data=urllib.parse.urlencode({'data': q}).encode(), headers={'User-Agent': 'kanchi-trip-app/1.0 (personal offline map)'})
        data = json.load(urllib.request.urlopen(req, timeout=240))
        break
    except Exception as ex:
        print('retry', ex); time.sleep(30 * (attempt + 1))
else:
    sys.exit('Overpass failed')

def kind(t):
    if t.get('shop') == 'convenience': return 'konbini'
    if t.get('amenity') == 'atm': return 'atm'
    if t.get('amenity') in ('locker', 'luggage_locker'): return 'locker'
    if t.get('shop') == 'chemist' or t.get('amenity') == 'pharmacy': return 'drugstore'
    if t.get('amenity') == 'toilets': return 'toilet'

items = []
for el in data['elements']:
    t = el.get('tags', {})
    lat = el.get('lat') or el.get('center', {}).get('lat'); lng = el.get('lon') or el.get('center', {}).get('lon')
    k = kind(t)
    if not (lat and k): continue
    name = t.get('brand:en') or t.get('name:en') or t.get('brand') or t.get('name') or t.get('operator:en') or t.get('operator') or ''
    if k == 'atm' and not name: name = t.get('operator', '')
    items.append([round(lat, 6), round(lng, 6), k, name[:40]])
json.dump({'v': 1, 'at': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'items': items}, open(f'maps/{city}-essentials.json', 'w'), ensure_ascii=False, separators=(',', ':'))
print(city, len(items), 'essentials')
