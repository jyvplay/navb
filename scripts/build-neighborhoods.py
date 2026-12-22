"""Bounded OSM 0.6 neighborhood snapshots. Never download a statewide archive.
All intermediate binaries live in a disposable directory; only tiny indexable excerpts survive.
Run: python3 scripts/build-neighborhoods.py [slug ...]. OSM: ODbL 1.0."""
import hashlib, os, sys, json, gzip, zlib, base64, math, tempfile, subprocess, time, urllib.request
from pathlib import Path
from datetime import datetime, timezone
ROOT=Path(__file__).resolve().parent.parent
DEST=ROOT/'data/neighborhoods'; DEST.mkdir(parents=True,exist_ok=True)
AREAS=[('golden','Golden','Colorado','CO',39.7557,-105.2207),('savannah','Savannah','Georgia','GA',32.0749,-81.0926),('jacksonville','Jacksonville','Florida','FL',30.3158,-81.6807),('nashville','Nashville','Tennessee','TN',36.1576,-86.7764),('springfield','Springfield','Illinois','IL',39.8005,-89.6509),('columbus','Columbus','Ohio','OH',39.9486,-82.993),('pittsburgh','Pittsburgh','Pennsylvania','PA',40.4515,-79.9958),('raleigh','Raleigh','North Carolina','NC',35.782,-78.634),('indianapolis','Indianapolis','Indiana','IN',39.766,-86.151),('rochester','Rochester','New York','NY',43.155,-77.608),('wichita','Wichita','Kansas','KS',37.687,-97.333),('kansas-city','Kansas City','Missouri','MO',39.094,-94.584),('madison','Madison','Wisconsin','WI',43.073,-89.387),('minneapolis','Minneapolis','Minnesota','MN',44.976,-93.269),('des-moines','Des Moines','Iowa','IA',41.586,-93.625),('omaha','Omaha','Nebraska','NE',41.256,-95.934),('tulsa','Tulsa','Oklahoma','OK',36.152,-95.989),('detroit','Detroit','Michigan','MI',42.332,-83.048)]
AREAS += [('portland-maine','Portland','Maine','ME',43.657,-70.259),('portsmouth','Portsmouth','New Hampshire','NH',43.076,-70.757),('boston','Boston','Massachusetts','MA',42.345,-71.075),('providence','Providence','Rhode Island','RI',41.824,-71.412),('new-haven','New Haven','Connecticut','CT',41.307,-72.924),('newark','Newark','New Jersey','NJ',40.735,-74.169),('wilmington','Wilmington','Delaware','DE',39.745,-75.549),('baltimore','Baltimore','Maryland','MD',39.287,-76.607),('richmond','Richmond','Virginia','VA',37.541,-77.435),('charleston','Charleston','South Carolina','SC',32.780,-79.932),('washington','Washington','District of Columbia','DC',38.9,-77.035),('burlington','Burlington','Vermont','VT',44.475,-73.213),('louisville','Louisville','Kentucky','KY',38.252,-85.756),('charleston-wv','Charleston','West Virginia','WV',38.349,-81.631),('birmingham','Birmingham','Alabama','AL',33.516,-86.806),('little-rock','Little Rock','Arkansas','AR',34.748,-92.273),('fargo','Fargo','North Dakota','ND',46.877,-96.789),('sioux-falls','Sioux Falls','South Dakota','SD',43.545,-96.728),('jackson','Jackson','Mississippi','MS',32.298,-90.185)]
AREAS += [
 ('new-orleans','New Orleans','Louisiana','LA',29.954,-90.068),
 ('dallas','Dallas','Texas','TX',32.781,-96.797),
 ('austin','Austin','Texas','TX',30.268,-97.743),
 ('billings','Billings','Montana','MT',45.783,-108.501),
 ('cheyenne','Cheyenne','Wyoming','WY',41.135,-104.820),
 ('albuquerque','Albuquerque','New Mexico','NM',35.084,-106.651),
 ('cleveland','Cleveland','Ohio','OH',41.499,-81.694),
 ('chicago','Chicago','Illinois','IL',41.882,-87.628),
 ('st-louis','St. Louis','Missouri','MO',38.627,-90.199),
 ('milwaukee','Milwaukee','Wisconsin','WI',43.039,-87.907),
 ('miami','Miami','Florida','FL',25.774,-80.192),
 ('atlanta','Atlanta','Georgia','GA',33.754,-84.390),
 ('charlotte','Charlotte','North Carolina','NC',35.227,-80.843),
 ('philadelphia','Philadelphia','Pennsylvania','PA',39.952,-75.164),
 ('manhattan','New York','New York','NY',40.742,-73.988),
 ('salt-lake-city','Salt Lake City','Utah','UT',40.761,-111.891),
 ('phoenix','Phoenix','Arizona','AZ',33.448,-112.074),
 ('las-vegas','Las Vegas','Nevada','NV',36.168,-115.141),
 ('boise','Boise','Idaho','ID',43.615,-116.202),
 ('seattle','Seattle','Washington','WA',47.606,-122.332),
 ('portland-or','Portland','Oregon','OR',45.519,-122.679),
 ('san-francisco','San Francisco','California','CA',37.789,-122.401),
 ('anchorage','Anchorage','Alaska','AK',61.218,-149.900),
 ('honolulu','Honolulu','Hawaii','HI',21.307,-157.858),
]
# Additional verified, sub-square-kilometre city excerpts across Appalachian steep
# terrain, Eastern metros and Middle States. These are NOT statewide routing graphs.
AREAS += [
 ('bluefield-wv','Bluefield','West Virginia','WV',37.2695,-81.2215),
 ('princeton-wv','Princeton','West Virginia','WV',37.3662,-81.1026),
 ('beckley-wv','Beckley','West Virginia','WV',37.7779,-81.1882),
 ('morgantown-wv','Morgantown','West Virginia','WV',39.6281,-79.9559),
 ('huntington-wv','Huntington','West Virginia','WV',38.4193,-82.4452),
 ('roanoke-va','Roanoke','Virginia','VA',37.2710,-79.9416),
 ('bristol-tn','Bristol','Tennessee','TN',36.5951,-82.1887),
 ('knoxville-tn','Knoxville','Tennessee','TN',35.9607,-83.9232),
 ('memphis-tn','Memphis','Tennessee','TN',35.1485,-90.0517),
 ('asheville-nc','Asheville','North Carolina','NC',35.5951,-82.5515),
 ('scranton-pa','Scranton','Pennsylvania','PA',41.4070,-75.6630),
 ('state-college-pa','State College','Pennsylvania','PA',40.7920,-77.8600),
 ('buffalo-ny','Buffalo','New York','NY',42.8862,-78.8788),
 ('akron-oh','Akron','Ohio','OH',41.0814,-81.5190),
 ('cincinnati-oh','Cincinnati','Ohio','OH',39.1031,-84.5120),
 ('toledo-oh','Toledo','Ohio','OH',41.6529,-83.5378),
 ('lexington-ky','Lexington','Kentucky','KY',38.0464,-84.4971),
 ('evansville-in','Evansville','Indiana','IN',37.9716,-87.5711),
 ('peoria-il','Peoria','Illinois','IL',40.6936,-89.5890),
 ('champaign-il','Champaign','Illinois','IL',40.1164,-88.2434),
]
# Session-2 expansion: more bounded (~1 km2) city-center excerpts. Still NOT statewide graphs.
AREAS += [
 ('denver','Denver','Colorado','CO',39.7392,-104.9903),('colorado-springs','Colorado Springs','Colorado','CO',38.8339,-104.8214),
 ('houston','Houston','Texas','TX',29.7604,-95.3698),('san-antonio','San Antonio','Texas','TX',29.4241,-98.4936),
 ('fort-worth','Fort Worth','Texas','TX',32.7555,-97.3308),('el-paso','El Paso','Texas','TX',31.7587,-106.4869),
 ('lubbock','Lubbock','Texas','TX',33.5779,-101.8552),('amarillo','Amarillo','Texas','TX',35.2220,-101.8313),
 ('los-angeles','Los Angeles','California','CA',34.0522,-118.2437),('san-diego','San Diego','California','CA',32.7157,-117.1611),
 ('san-jose','San Jose','California','CA',37.3382,-121.8863),('sacramento','Sacramento','California','CA',38.5816,-121.4944),
 ('fresno','Fresno','California','CA',36.7378,-119.7871),('tampa','Tampa','Florida','FL',27.9506,-82.4572),
 ('orlando','Orlando','Florida','FL',28.5383,-81.3792),('tallahassee','Tallahassee','Florida','FL',30.4383,-84.2807),
 ('oklahoma-city','Oklahoma City','Oklahoma','OK',35.4676,-97.5164),('tucson','Tucson','Arizona','AZ',32.2226,-110.9747),
 ('flagstaff','Flagstaff','Arizona','AZ',35.1983,-111.6513),('reno','Reno','Nevada','NV',39.5296,-119.8138),
 ('spokane','Spokane','Washington','WA',47.6588,-117.4260),('eugene','Eugene','Oregon','OR',44.0521,-123.0868),
 ('norfolk','Norfolk','Virginia','VA',36.8508,-76.2859),('greensboro','Greensboro','North Carolina','NC',36.0726,-79.7920),
 ('columbia-sc','Columbia','South Carolina','SC',34.0007,-81.0348),('mobile','Mobile','Alabama','AL',30.6954,-88.0399),
 ('montgomery','Montgomery','Alabama','AL',32.3792,-86.3077),('baton-rouge','Baton Rouge','Louisiana','LA',30.4515,-91.1871),
 ('shreveport','Shreveport','Louisiana','LA',32.5252,-93.7502),('missoula','Missoula','Montana','MT',46.8721,-113.9940),
 ('rapid-city','Rapid City','South Dakota','SD',44.0805,-103.2310),('bismarck','Bismarck','North Dakota','ND',46.8083,-100.7837),
 ('duluth','Duluth','Minnesota','MN',46.7867,-92.1005),('green-bay','Green Bay','Wisconsin','WI',44.5133,-88.0133),
 ('grand-rapids','Grand Rapids','Michigan','MI',42.9634,-85.6681),('lincoln','Lincoln','Nebraska','NE',40.8136,-96.7026),
 ('topeka','Topeka','Kansas','KS',39.0473,-95.6752),('fort-wayne','Fort Wayne','Indiana','IN',41.0793,-85.1394),
 ('dayton-oh','Dayton','Ohio','OH',39.7589,-84.1916),('hartford','Hartford','Connecticut','CT',41.7658,-72.6734),
 ('albany-ny','Albany','New York','NY',42.6526,-73.7562),('syracuse-ny','Syracuse','New York','NY',43.0481,-76.1474),
 ('harrisburg-pa','Harrisburg','Pennsylvania','PA',40.2732,-76.8867),('manchester-nh','Manchester','New Hampshire','NH',42.9956,-71.4548),
 ('augusta-me','Augusta','Maine','ME',44.3106,-69.7795),('montpelier','Montpelier','Vermont','VT',44.2601,-72.5754),
 ('santa-fe','Santa Fe','New Mexico','NM',35.6870,-105.9378),('moab','Moab','Utah','UT',38.5733,-109.5498),
 ('st-george-ut','St. George','Utah','UT',37.0965,-113.5684),('casper','Casper','Wyoming','WY',42.8505,-106.3243),
 ('fairbanks','Fairbanks','Alaska','AK',64.8378,-147.7164),('hilo','Hilo','Hawaii','HI',19.7297,-155.0900),
 ('chattanooga','Chattanooga','Tennessee','TN',35.0456,-85.3097),('wheeling-wv','Wheeling','West Virginia','WV',40.0640,-80.7209),
 ('toronto','Toronto','Ontario','ON',43.6532,-79.3832),('montreal','Montreal','Quebec','QC',45.5017,-73.5673),
 ('vancouver','Vancouver','British Columbia','BC',49.2827,-123.1207),('calgary','Calgary','Alberta','AB',51.0447,-114.0719),
 ('ottawa','Ottawa','Ontario','ON',45.4215,-75.6972),('edmonton','Edmonton','Alberta','AB',53.5461,-113.4938),
 ('winnipeg','Winnipeg','Manitoba','MB',49.8951,-97.1384),('halifax','Halifax','Nova Scotia','NS',44.6488,-63.5752),
 ('mexico-city','Mexico City','Ciudad de Mexico','CMX',19.4326,-99.1332),('guadalajara','Guadalajara','Jalisco','JAL',20.6597,-103.3496),
 ('monterrey','Monterrey','Nuevo Leon','NL',25.6866,-100.3161),
]
# Session-2b expansion: additional state capitals, secondary metros, and CA/MX hubs (~1 km2 bounded excerpts).
AREAS += [
 ('trenton-nj','Trenton','New Jersey','NJ',40.2206,-74.7597),('dover-de','Dover','Delaware','DE',39.1582,-75.5244),
 ('concord-nh','Concord','New Hampshire','NH',43.2081,-71.5376),('annapolis-md','Annapolis','Maryland','MD',38.9784,-76.4922),
 ('charlottesville-va','Charlottesville','Virginia','VA',38.0293,-78.4767),('durham-nc','Durham','North Carolina','NC',35.9940,-78.8986),
 ('plano-tx','Plano','Texas','TX',33.0198,-96.6989),('corpus-christi-tx','Corpus Christi','Texas','TX',27.8006,-97.3964),
 ('oakland-ca','Oakland','California','CA',37.8044,-122.2712),('bakersfield-ca','Bakersfield','California','CA',35.3733,-119.0187),
 ('mesa-az','Mesa','Arizona','AZ',33.4152,-111.8315),('fayetteville-ar','Fayetteville','Arkansas','AR',36.0626,-94.1574),
 ('bozeman-mt','Bozeman','Montana','MT',45.6770,-111.0429),('kalamazoo-mi','Kalamazoo','Michigan','MI',42.2917,-85.5872),
 ('tacoma-wa','Tacoma','Washington','WA',47.2529,-122.4443),('salem-or','Salem','Oregon','OR',44.9429,-123.0351),
 ('victoria-bc','Victoria','British Columbia','BC',48.4284,-123.3656),('quebec-city-qc','Quebec City','Quebec','QC',46.8139,-71.2080),
 ('puebla-mx','Puebla','Puebla','PUE',19.0414,-98.2063),('tijuana-mx','Tijuana','Baja California','BCN',32.5329,-117.0371,.0034),
]
# Session 4: missing state capitals, mid-size metros and CA/MX centers (bounded ~1 km² excerpts; optional 7th field = half-span degrees).
AREAS += [
 ('long-beach-ca','Long Beach','California','CA',33.7701,-118.1937),('riverside-ca','Riverside','California','CA',33.9806,-117.3755),('santa-ana-ca','Santa Ana','California','CA',33.7455,-117.8677),('stockton-ca','Stockton','California','CA',37.9577,-121.2908),
 ('arlington-tx','Arlington','Texas','TX',32.7357,-97.1081),('laredo-tx','Laredo','Texas','TX',27.5064,-99.5075),('waco-tx','Waco','Texas','TX',31.5560,-97.1320),
 ('lansing-mi','Lansing','Michigan','MI',42.7335,-84.5555),('ann-arbor-mi','Ann Arbor','Michigan','MI',42.2808,-83.7430),('jefferson-city-mo','Jefferson City','Missouri','MO',38.5767,-92.1735),
 ('frankfort-ky','Frankfort','Kentucky','KY',38.2009,-84.8733),('pierre-sd','Pierre','South Dakota','SD',44.3683,-100.3510,.0055),('helena-mt','Helena','Montana','MT',46.5891,-112.0391),
 ('juneau-ak','Juneau','Alaska','AK',58.3019,-134.4197),('olympia-wa','Olympia','Washington','WA',47.0430,-122.9007),('carson-city-nv','Carson City','Nevada','NV',39.1638,-119.7674),
 ('augusta-ga','Augusta','Georgia','GA',33.4735,-81.9680),('macon-ga','Macon','Georgia','GA',32.8380,-83.6290),('gainesville-fl','Gainesville','Florida','FL',29.6516,-82.3248),
 ('pensacola-fl','Pensacola','Florida','FL',30.4130,-87.2150),('st-petersburg-fl','St. Petersburg','Florida','FL',27.7710,-82.6390),('fort-lauderdale-fl','Fort Lauderdale','Florida','FL',26.1205,-80.1430),
 ('huntsville-al','Huntsville','Alabama','AL',34.7304,-86.5861),('greenville-sc','Greenville','South Carolina','SC',34.8510,-82.3990),('winston-salem-nc','Winston-Salem','North Carolina','NC',36.0960,-80.2440),
 ('wilmington-nc','Wilmington','North Carolina','NC',34.2350,-77.9470),('allentown-pa','Allentown','Pennsylvania','PA',40.6023,-75.4714),('erie-pa','Erie','Pennsylvania','PA',42.1260,-80.0851),
 ('worcester-ma','Worcester','Massachusetts','MA',42.2626,-71.8023),('bridgeport-ct','Bridgeport','Connecticut','CT',41.1792,-73.1894),('jersey-city-nj','Jersey City','New Jersey','NJ',40.7178,-74.0431,.0035),
 ('youngstown-oh','Youngstown','Ohio','OH',41.0998,-80.6495),('rockford-il','Rockford','Illinois','IL',42.2711,-89.0940),('cedar-rapids-ia','Cedar Rapids','Iowa','IA',41.9779,-91.6656),
 ('rochester-mn','Rochester','Minnesota','MN',44.0230,-92.4630),('provo-ut','Provo','Utah','UT',40.2338,-111.6585),('ogden-ut','Ogden','Utah','UT',41.2230,-111.9738),
 ('fort-collins-co','Fort Collins','Colorado','CO',40.5853,-105.0770),('boulder-co','Boulder','Colorado','CO',40.0176,-105.2797),('pueblo-co','Pueblo','Colorado','CO',38.2680,-104.6100),
 ('grand-junction-co','Grand Junction','Colorado','CO',39.0680,-108.5650),('las-cruces-nm','Las Cruces','New Mexico','NM',32.3120,-106.7780),('yuma-az','Yuma','Arizona','AZ',32.7230,-114.6200),
 ('bend-or','Bend','Oregon','OR',44.0582,-121.3153),('bellingham-wa','Bellingham','Washington','WA',48.7519,-122.4787),('idaho-falls-id','Idaho Falls','Idaho','ID',43.4917,-112.0339),
 ('laramie-wy','Laramie','Wyoming','WY',41.3114,-105.5911),('hamilton-on','Hamilton','Ontario','ON',43.2557,-79.8711),('saskatoon-sk','Saskatoon','Saskatchewan','SK',52.1290,-106.6650),
 ('regina-sk','Regina','Saskatchewan','SK',50.4480,-104.6150),('st-johns-nl','St. John\'s','Newfoundland and Labrador','NL',47.5650,-52.7100),('merida-mx','Mérida','Yucatán','YUC',20.9674,-89.6237),
]
# Session 5: bounded Appalachian corridor / county seats and additional metro centres.
AREAS += [
 ('bluefield-east-river','Bluefield / East River','West Virginia','WV',37.2690,-81.1890),('wytheville-va','Wytheville','Virginia','VA',36.9485,-81.0848),
 ('pulaski-va','Pulaski','Virginia','VA',37.0479,-80.7798),('christiansburg-va','Christiansburg','Virginia','VA',37.1299,-80.4089),('blacksburg-va','Blacksburg','Virginia','VA',37.2296,-80.4139),
 ('hillsville-va','Hillsville','Virginia','VA',36.7626,-80.7348),('galax-va','Galax','Virginia','VA',36.6613,-80.9239),('lewisburg-wv','Lewisburg','West Virginia','WV',37.8018,-80.4456),
 ('fayetteville-wv','Fayetteville','West Virginia','WV',38.0529,-81.1037),('summersville-wv','Summersville','West Virginia','WV',38.2812,-80.8526),('logan-wv','Logan','West Virginia','WV',37.8487,-81.9876),
 ('staunton-va','Staunton','Virginia','VA',38.1496,-79.0717),('harrisonburg-va','Harrisonburg','Virginia','VA',38.4496,-78.8689),('winchester-va','Winchester','Virginia','VA',39.1857,-78.1633),
 ('lynchburg-va','Lynchburg','Virginia','VA',37.4138,-79.1422),('danville-va','Danville','Virginia','VA',36.5860,-79.3950),('martinsville-va','Martinsville','Virginia','VA',36.6915,-79.8725),
 ('abingdon-va','Abingdon','Virginia','VA',36.7098,-81.9773),('johnson-city-tn','Johnson City','Tennessee','TN',36.3134,-82.3535),('kingsport-tn','Kingsport','Tennessee','TN',36.5484,-82.5618),
 ('boone-nc','Boone','North Carolina','NC',36.2168,-81.6746),('hickory-nc','Hickory','North Carolina','NC',35.7345,-81.3445),('statesville-nc','Statesville','North Carolina','NC',35.7826,-80.8873),
 ('mount-airy-nc','Mount Airy','North Carolina','NC',36.4993,-80.6073),('bryson-city-nc','Bryson City','North Carolina','NC',35.4309,-83.4474),('waynesville-nc','Waynesville','North Carolina','NC',35.4887,-82.9887),
 ('cumberland-md','Cumberland','Maryland','MD',39.6529,-78.7625),('hagerstown-md','Hagerstown','Maryland','MD',39.6418,-77.7200),('frederick-md','Frederick','Maryland','MD',39.4143,-77.4105),
 ('gettysburg-pa','Gettysburg','Pennsylvania','PA',39.8309,-77.2311),('altoona-pa','Altoona','Pennsylvania','PA',40.5187,-78.3947),('johnstown-pa','Johnstown','Pennsylvania','PA',40.3267,-78.9220),
 ('williamsport-pa','Williamsport','Pennsylvania','PA',41.2412,-77.0011),('reading-pa','Reading','Pennsylvania','PA',40.3356,-75.9269),('lancaster-pa','Lancaster','Pennsylvania','PA',40.0379,-76.3055),
 ('belleville-on','Belleville','Ontario','ON',44.1630,-77.3832),('kingston-on','Kingston','Ontario','ON',44.2312,-76.4860),('sherbrooke-qc','Sherbrooke','Quebec','QC',45.4009,-71.8824),
 ('leon-mx','León','Guanajuato','GUA',21.1220,-101.6820,.0035),('queretaro-mx','Querétaro','Querétaro','QUE',20.5881,-100.3881,.0035),
]
# Session 6: further bounded county seats / Appalachian & Southeast corridor / CA+MX centres.
AREAS += [('parkersburg-wv', 'Parkersburg', 'West Virginia', 'WV', 39.2667, -81.5615), ('clarksburg-wv', 'Clarksburg', 'West Virginia', 'WV', 39.2806, -80.3445), ('martinsburg-wv', 'Martinsburg', 'West Virginia', 'WV', 39.4562, -77.9639), ('elkins-wv', 'Elkins', 'West Virginia', 'WV', 38.9262, -79.8467), ('welch-wv', 'Welch', 'West Virginia', 'WV', 37.4329, -81.5848), ('marion-va', 'Marion', 'Virginia', 'VA', 36.8348, -81.5148), ('tazewell-va', 'Tazewell', 'Virginia', 'VA', 37.1151, -81.5193), ('richlands-va', 'Richlands', 'Virginia', 'VA', 37.0932, -81.7932), ('radford-va', 'Radford', 'Virginia', 'VA', 37.1318, -80.5764), ('salem-va', 'Salem', 'Virginia', 'VA', 37.2935, -80.0548), ('lexington-va', 'Lexington', 'Virginia', 'VA', 37.784, -79.4428), ('fredericksburg-va', 'Fredericksburg', 'Virginia', 'VA', 38.3032, -77.4605), ('petersburg-va', 'Petersburg', 'Virginia', 'VA', 37.2279, -77.4019), ('pikeville-ky', 'Pikeville', 'Kentucky', 'KY', 37.4793, -82.5188), ('hazard-ky', 'Hazard', 'Kentucky', 'KY', 37.2498, -83.1932), ('bowling-green-ky', 'Bowling Green', 'Kentucky', 'KY', 36.9685, -86.4808), ('paducah-ky', 'Paducah', 'Kentucky', 'KY', 37.0834, -88.6), ('owensboro-ky', 'Owensboro', 'Kentucky', 'KY', 37.7719, -87.1112), ('athens-oh', 'Athens', 'Ohio', 'OH', 39.3292, -82.1013), ('zanesville-oh', 'Zanesville', 'Ohio', 'OH', 39.9403, -82.0132), ('marietta-oh', 'Marietta', 'Ohio', 'OH', 39.4154, -81.4548), ('canton-oh', 'Canton', 'Ohio', 'OH', 40.7989, -81.3784), ('mansfield-oh', 'Mansfield', 'Ohio', 'OH', 40.7584, -82.5154), ('lima-oh', 'Lima', 'Ohio', 'OH', 40.7426, -84.1052), ('fayetteville-nc', 'Fayetteville', 'North Carolina', 'NC', 35.0527, -78.8784), ('rocky-mount-nc', 'Rocky Mount', 'North Carolina', 'NC', 35.9382, -77.7905), ('greenville-nc', 'Greenville', 'North Carolina', 'NC', 35.6127, -77.3664), ('new-bern-nc', 'New Bern', 'North Carolina', 'NC', 35.1085, -77.0441), ('spartanburg-sc', 'Spartanburg', 'South Carolina', 'SC', 34.9496, -81.932), ('rock-hill-sc', 'Rock Hill', 'South Carolina', 'SC', 34.9249, -81.0251), ('florence-sc', 'Florence', 'South Carolina', 'SC', 34.1954, -79.7626), ('athens-ga', 'Athens', 'Georgia', 'GA', 33.9519, -83.3576), ('columbus-ga', 'Columbus', 'Georgia', 'GA', 32.461, -84.9877), ('valdosta-ga', 'Valdosta', 'Georgia', 'GA', 30.8327, -83.2785), ('albany-ga', 'Albany', 'Georgia', 'GA', 31.5785, -84.1557), ('jackson-tn', 'Jackson', 'Tennessee', 'TN', 35.6145, -88.8139), ('clarksville-tn', 'Clarksville', 'Tennessee', 'TN', 36.5298, -87.3595), ('murfreesboro-tn', 'Murfreesboro', 'Tennessee', 'TN', 35.8456, -86.3903), ('cookeville-tn', 'Cookeville', 'Tennessee', 'TN', 36.1628, -85.5016), ('tuscaloosa-al', 'Tuscaloosa', 'Alabama', 'AL', 33.2098, -87.5692), ('dothan-al', 'Dothan', 'Alabama', 'AL', 31.2232, -85.3905), ('florence-al', 'Florence', 'Alabama', 'AL', 34.7998, -87.6773), ('hattiesburg-ms', 'Hattiesburg', 'Mississippi', 'MS', 31.3271, -89.2903), ('tupelo-ms', 'Tupelo', 'Mississippi', 'MS', 34.2576, -88.7034), ('gulfport-ms', 'Gulfport', 'Mississippi', 'MS', 30.3674, -89.0928), ('london-on', 'London', 'Ontario', 'ON', 42.9849, -81.2453), ('windsor-on', 'Windsor', 'Ontario', 'ON', 42.3149, -83.0364), ('moncton-nb', 'Moncton', 'New Brunswick', 'NB', 46.0878, -64.7782), ('fredericton-nb', 'Fredericton', 'New Brunswick', 'NB', 45.9636, -66.6431), ('charlottetown-pe', 'Charlottetown', 'Prince Edward Island', 'PE', 46.2382, -63.1311), ('chihuahua-mx', 'Chihuahua', 'Chihuahua', 'CHH', 28.6353, -106.0889, 0.0035), ('hermosillo-mx', 'Hermosillo', 'Sonora', 'SON', 29.0729, -110.9559, 0.0035)]
# Session nav32: further bounded (~1 km2) Canadian and Mexican city-centre excerpts. Still NOT regional graphs.
AREAS += [
 ('london-on','London','Ontario','ON',42.9849,-81.2453),('windsor-on','Windsor','Ontario','ON',42.3149,-83.0364),('kitchener-on','Kitchener','Ontario','ON',43.4516,-80.4925),
 ('sudbury-on','Sudbury','Ontario','ON',46.4917,-80.9930),('thunder-bay-on','Thunder Bay','Ontario','ON',48.3809,-89.2477),('saint-john-nb','Saint John','New Brunswick','NB',45.2733,-66.0633),
 ('fredericton-nb','Fredericton','New Brunswick','NB',45.9636,-66.6431),('moncton-nb','Moncton','New Brunswick','NB',46.0878,-64.7782),('sydney-ns','Sydney','Nova Scotia','NS',46.1368,-60.1942),
 ('trois-rivieres-qc','Trois-Rivi\u00e8res','Quebec','QC',46.3432,-72.5477),('gatineau-qc','Gatineau','Quebec','QC',45.4765,-75.7013),('saguenay-qc','Saguenay','Quebec','QC',48.4280,-71.0686),
 ('lethbridge-ab','Lethbridge','Alberta','AB',49.6935,-112.8418),('red-deer-ab','Red Deer','Alberta','AB',52.2681,-113.8112),('kelowna-bc','Kelowna','British Columbia','BC',49.8880,-119.4960),
 ('kamloops-bc','Kamloops','British Columbia','BC',50.6745,-120.3273),('prince-george-bc','Prince George','British Columbia','BC',53.9171,-122.7497),('brandon-mb','Brandon','Manitoba','MB',49.8485,-99.9501),
 ('moose-jaw-sk','Moose Jaw','Saskatchewan','SK',50.3934,-105.5519),('corner-brook-nl','Corner Brook','Newfoundland and Labrador','NL',48.9500,-57.9500),
 ('cuernavaca-mx','Cuernavaca','Morelos','MOR',18.9242,-99.2216),('toluca-mx','Toluca','Estado de M\u00e9xico','MEX',19.2826,-99.6557),('morelia-mx','Morelia','Michoac\u00e1n','MIC',19.7060,-101.1950),
 ('san-luis-potosi-mx','San Luis Potos\u00ed','San Luis Potos\u00ed','SLP',22.1565,-100.9855),('saltillo-mx','Saltillo','Coahuila','COA',25.4232,-101.0053),('torreon-mx','Torre\u00f3n','Coahuila','COA',25.5428,-103.4068),
 ('culiacan-mx','Culiac\u00e1n','Sinaloa','SIN',24.8091,-107.3940),('mazatlan-mx','Mazatl\u00e1n','Sinaloa','SIN',23.2494,-106.4111),('veracruz-mx','Veracruz','Veracruz','VER',19.1738,-96.1342),
 ('xalapa-mx','Xalapa','Veracruz','VER',19.5438,-96.9102),('oaxaca-mx','Oaxaca','Oaxaca','OAX',17.0732,-96.7266),('villahermosa-mx','Villahermosa','Tabasco','TAB',17.9892,-92.9475),
 ('tuxtla-gutierrez-mx','Tuxtla Guti\u00e9rrez','Chiapas','CHP',16.7528,-93.1152),('acapulco-mx','Acapulco','Guerrero','GRO',16.8531,-99.8237),('la-paz-mx','La Paz','Baja California Sur','BCS',24.1426,-110.3128),
 ('ciudad-juarez-mx','Ciudad Ju\u00e1rez','Chihuahua','CHH',31.6904,-106.4245),('reynosa-mx','Reynosa','Tamaulipas','TAM',26.0508,-98.2979),('matamoros-mx','Matamoros','Tamaulipas','TAM',25.8697,-97.5027),
 ('nuevo-laredo-mx','Nuevo Laredo','Tamaulipas','TAM',27.4763,-99.5164),('mexicali-mx','Mexicali','Baja California','BCN',32.6245,-115.4523),('ensenada-mx','Ensenada','Baja California','BCN',31.8667,-116.5964),
 ('campeche-mx','Campeche','Campeche','CAM',19.8301,-90.5349),('colima-mx','Colima','Colima','COL',19.2433,-103.7250),('durango-mx','Durango','Durango','DUR',24.0277,-104.6532),
 ('zacatecas-mx','Zacatecas','Zacatecas','ZAC',22.7709,-102.5832),('tepic-mx','Tepic','Nayarit','NAY',21.5042,-104.8946),('pachuca-mx','Pachuca','Hidalgo','HID',20.1011,-98.7591),
]
CLASSES={'motorway','trunk','primary','secondary','tertiary','motorway_link','trunk_link','primary_link','secondary_link','tertiary_link','residential','unclassified','living_street'}
enc=lambda v:json.dumps(v,separators=(',',':'),ensure_ascii=False).encode()
sha=lambda b:hashlib.sha256(b).hexdigest()
b64=lambda b:base64.b64encode(b).decode()
# Session 9: major cities and second metro neighbourhoods not in the reference index (bounded ~1 km² each).
AREAS += [
 ('pasadena', 'Pasadena', 'California', 'CA', 34.1478, -118.1445),
 ('santa-monica', 'Santa Monica', 'California', 'CA', 34.0195, -118.4912),
 ('anaheim', 'Anaheim', 'California', 'CA', 33.8366, -117.9143),
 ('berkeley', 'Berkeley', 'California', 'CA', 37.8716, -122.2727),
 ('saint-paul', 'Saint Paul', 'Minnesota', 'MN', 44.9537, -93.09),
 ('virginia-beach', 'Virginia Beach', 'Virginia', 'VA', 36.8529, -75.978),
 ('scottsdale', 'Scottsdale', 'Arizona', 'AZ', 33.4942, -111.9261),
 ('brooklyn', 'Brooklyn', 'New York', 'NY', 40.6928, -73.9903),
 ('bronx', 'Bronx', 'New York', 'NY', 40.8448, -73.8648),
 ('henderson-nv', 'Henderson', 'Nevada', 'NV', 36.0395, -114.9817),
 ('arlington-va', 'Arlington', 'Virginia', 'VA', 38.8816, -77.091),
 ('south-bend', 'South Bend', 'Indiana', 'IN', 41.6764, -86.252),
 ('springfield-il', 'Springfield', 'Illinois', 'IL', 39.7817, -89.6501),
 ('galveston', 'Galveston', 'Texas', 'TX', 29.3013, -94.7977),
 ('key-west', 'Key West', 'Florida', 'FL', 24.5551, -81.78),
 ('myrtle-beach', 'Myrtle Beach', 'South Carolina', 'SC', 33.6891, -78.8867),
 ('bangor', 'Bangor', 'Maine', 'ME', 44.8016, -68.7712),
 ('mississauga', 'Mississauga', 'Ontario', 'ON', 43.589, -79.6441),
 ('surrey-bc', 'Surrey', 'British Columbia', 'BC', 49.1913, -122.849),
 ('laval-qc', 'Laval', 'Quebec', 'QC', 45.6066, -73.7124),
 ('cancun', 'Cancún', 'Quintana Roo', 'ROO', 21.1619, -86.8515),
 ('ciudad-juarez', 'Ciudad Juárez', 'Chihuahua', 'CHH', 31.7381, -106.487),
 ('aguascalientes', 'Aguascalientes', 'Aguascalientes', 'AGU', 21.8818, -102.2916),
]

# Session expansion: more bounded (~1 km2) city-centre excerpts. Still NOT statewide graphs.
AREAS += [
 ('santa-barbara-ca', 'Santa Barbara', 'California', 'CA', 34.4208, -119.6982),
 ('santa-rosa-ca', 'Santa Rosa', 'California', 'CA', 38.4404, -122.7141),
 ('norman-ok', 'Norman', 'Oklahoma', 'OK', 35.2226, -97.4395),
 ('springfield-mo', 'Springfield', 'Missouri', 'MO', 37.209, -93.2923),
 ('columbia-mo', 'Columbia', 'Missouri', 'MO', 38.9517, -92.3341),
 ('warren-oh', 'Warren', 'Ohio', 'OH', 41.2376, -80.8184),
]

# Session expansion (regional centres and corridor towns). Still NOT statewide graphs.
AREAS += [
 ('bellevue-wa', 'Bellevue', 'Washington', 'WA', 47.6101, -122.2015),
 ('everett-wa', 'Everett', 'Washington', 'WA', 47.979, -122.2021),
 ('yakima-wa', 'Yakima', 'Washington', 'WA', 46.6021, -120.5059),
 ('medford-or', 'Medford', 'Oregon', 'OR', 42.3265, -122.8756),
 ('redding-ca', 'Redding', 'California', 'CA', 40.5865, -122.3917),
 ('chico-ca', 'Chico', 'California', 'CA', 39.7285, -121.8375),
 ('san-luis-obispo-ca', 'San Luis Obispo', 'California', 'CA', 35.2828, -120.6596),
 ('ventura-ca', 'Ventura', 'California', 'CA', 34.2746, -119.229),
 ('palm-springs-ca', 'Palm Springs', 'California', 'CA', 33.8303, -116.5453),
 ('pocatello-id', 'Pocatello', 'Idaho', 'ID', 42.8713, -112.4455),
 ('great-falls-mt', 'Great Falls', 'Montana', 'MT', 47.5053, -111.3008),
 ('sheridan-wy', 'Sheridan', 'Wyoming', 'WY', 44.7972, -106.9562),
 ('durango-co', 'Durango', 'Colorado', 'CO', 37.2753, -107.8801),
 ('greeley-co', 'Greeley', 'Colorado', 'CO', 40.4233, -104.7091),
 ('logan-ut', 'Logan', 'Utah', 'UT', 41.737, -111.8338),
 ('prescott-az', 'Prescott', 'Arizona', 'AZ', 34.54, -112.4685),
 ('roswell-nm', 'Roswell', 'New Mexico', 'NM', 33.3943, -104.523),
 ('farmington-nm', 'Farmington', 'New Mexico', 'NM', 36.7281, -108.2187),
 ('midland-tx', 'Midland', 'Texas', 'TX', 31.9973, -102.0779),
 ('odessa-tx', 'Odessa', 'Texas', 'TX', 31.8457, -102.3676),
 ('abilene-tx', 'Abilene', 'Texas', 'TX', 32.4487, -99.7331),
 ('wichita-falls-tx', 'Wichita Falls', 'Texas', 'TX', 33.9137, -98.4934),
 ('tyler-tx', 'Tyler', 'Texas', 'TX', 32.3513, -95.3011),
 ('beaumont-tx', 'Beaumont', 'Texas', 'TX', 30.0802, -94.1266),
 ('brownsville-tx', 'Brownsville', 'Texas', 'TX', 25.9017, -97.4975),
 ('mcallen-tx', 'McAllen', 'Texas', 'TX', 26.2034, -98.23),
 ('lake-charles-la', 'Lake Charles', 'Louisiana', 'LA', 30.2266, -93.2174),
 ('lafayette-la', 'Lafayette', 'Louisiana', 'LA', 30.2241, -92.0198),
 ('monroe-la', 'Monroe', 'Louisiana', 'LA', 32.5093, -92.1193),
 ('daytona-beach-fl', 'Daytona Beach', 'Florida', 'FL', 29.2108, -81.0228),
 ('sarasota-fl', 'Sarasota', 'Florida', 'FL', 27.3364, -82.5307),
 ('fort-myers-fl', 'Fort Myers', 'Florida', 'FL', 26.6406, -81.8723),
 ('salisbury-md', 'Salisbury', 'Maryland', 'MD', 38.3607, -75.5994),
 ('atlantic-city-nj', 'Atlantic City', 'New Jersey', 'NJ', 39.3643, -74.4229),
 ('binghamton-ny', 'Binghamton', 'New York', 'NY', 42.0987, -75.918),
 ('utica-ny', 'Utica', 'New York', 'NY', 43.1009, -75.2327),
 ('plattsburgh-ny', 'Plattsburgh', 'New York', 'NY', 44.6995, -73.4529),
 ('rutland-vt', 'Rutland', 'Vermont', 'VT', 43.6106, -72.9726),
 ('lewiston-me', 'Lewiston', 'Maine', 'ME', 44.1004, -70.2148),
 ('nashua-nh', 'Nashua', 'New Hampshire', 'NH', 42.7654, -71.4676),
 ('springfield-ma', 'Springfield', 'Massachusetts', 'MA', 42.1015, -72.5898),
 ('waterbury-ct', 'Waterbury', 'Connecticut', 'CT', 41.5582, -73.0515),
 ('stamford-ct', 'Stamford', 'Connecticut', 'CT', 41.0534, -73.5387),
 ('newport-ri', 'Newport', 'Rhode Island', 'RI', 41.4901, -71.3128),
]

# Session expansion (corridor towns on US routes). Still NOT statewide graphs.
AREAS += [
 ('elko-nv', 'Elko', 'Nevada', 'NV', 40.8324, -115.7631),
 ('winnemucca-nv', 'Winnemucca', 'Nevada', 'NV', 40.973, -117.7357),
 ('twin-falls-id', 'Twin Falls', 'Idaho', 'ID', 42.5558, -114.4701),
 ('rock-springs-wy', 'Rock Springs', 'Wyoming', 'WY', 41.5875, -109.2029),
 ('gillette-wy', 'Gillette', 'Wyoming', 'WY', 44.2911, -105.5022),
 ('minot-nd', 'Minot', 'North Dakota', 'ND', 48.2325, -101.2963),
 ('grand-forks-nd', 'Grand Forks', 'North Dakota', 'ND', 47.9253, -97.0329),
 ('aberdeen-sd', 'Aberdeen', 'South Dakota', 'SD', 45.4647, -98.4865),
 ('north-platte-ne', 'North Platte', 'Nebraska', 'NE', 41.1239, -100.7654),
 ('hays-ks', 'Hays', 'Kansas', 'KS', 38.8792, -99.3268),
 ('garden-city-ks', 'Garden City', 'Kansas', 'KS', 37.9717, -100.8727),
 ('dodge-city-ks', 'Dodge City', 'Kansas', 'KS', 37.7528, -100.0171),
 ('clovis-nm', 'Clovis', 'New Mexico', 'NM', 34.4048, -103.2052),
 ('alamogordo-nm', 'Alamogordo', 'New Mexico', 'NM', 32.8995, -105.9603),
 ('kingman-az', 'Kingman', 'Arizona', 'AZ', 35.1894, -114.053),
 ('winslow-az', 'Winslow', 'Arizona', 'AZ', 35.0242, -110.6974),
 ('cortez-co', 'Cortez', 'Colorado', 'CO', 37.3489, -108.5859),
 ('rawlins-wy', 'Rawlins', 'Wyoming', 'WY', 41.7911, -107.2387),
 ('pendleton-or', 'Pendleton', 'Oregon', 'OR', 45.6721, -118.7886),
 ('klamath-falls-or', 'Klamath Falls', 'Oregon', 'OR', 42.2249, -121.7817),
 ('presque-isle-me', 'Presque Isle', 'Maine', 'ME', 46.6811, -68.0159),
 ('st-johnsbury-vt', 'St. Johnsbury', 'Vermont', 'VT', 44.4195, -72.0151),
 ('watertown-ny', 'Watertown', 'New York', 'NY', 43.9748, -75.9108),
 ('elmira-ny', 'Elmira', 'New York', 'NY', 42.0898, -76.8077),
 ('texarkana-tx', 'Texarkana', 'Texas', 'TX', 33.4418, -94.0377),
 ('sault-ste-marie-mi', 'Sault Ste. Marie', 'Michigan', 'MI', 46.4953, -84.3453),
 ('marquette-mi', 'Marquette', 'Michigan', 'MI', 46.5436, -87.3954),
 ('eau-claire-wi', 'Eau Claire', 'Wisconsin', 'WI', 44.8113, -91.4985),
 ('dubuque-ia', 'Dubuque', 'Iowa', 'IA', 42.5006, -90.6646),
 ('sioux-city-ia', 'Sioux City', 'Iowa', 'IA', 42.4963, -96.4049),
 ('fairbanks-ak2', 'Wasilla', 'Alaska', 'AK', 61.5814, -149.4394),
 ('kelowna-bc', 'Kelowna', 'British Columbia', 'BC', 49.888, -119.496),
]

# Bounded new source windows; not statewide road coverage.
AREAS += [
 ('brookings-sd', 'Brookings', 'South Dakota', 'SD', 44.3114, -96.7984),
 ('manhattan-ks', 'Manhattan', 'Kansas', 'KS', 39.1836, -96.5717),
 ('flagler-co', 'Flagler', 'Colorado', 'CO', 39.2933, -103.0677),
 ('altoona-ia', 'Altoona', 'Iowa', 'IA', 41.6442, -93.4647),
 ('anniston-al', 'Anniston', 'Alabama', 'AL', 33.6598, -85.8316),
 ('medicine-hat-ab', 'Medicine Hat', 'Alberta', 'AB', 50.04, -110.68),
 ('muskogee-ok', 'Muskogee', 'Oklahoma', 'OK', 35.7479, -95.3697),
 ('lafayette-in', 'Lafayette', 'Indiana', 'IN', 40.4167, -86.8753),
]

# Three overlapping windows around the Golden US-6/CO-470 approach and city streets.
# Sources stay separate and stitch only at matching OSM way/node approaches.
AREAS += [
 ('golden-approach', 'Golden US-6 approach', 'Colorado', 'CO', 39.7288, -105.2065, .0075),
 ('golden-sixth', 'Golden Sixth Avenue corridor', 'Colorado', 'CO', 39.7395, -105.2144, .0075),
 ('golden-south-table', 'Golden South Table streets', 'Colorado', 'CO', 39.7512, -105.215, .0075),
 ('fort-erie', 'Fort Erie / Peace Bridge', 'Ontario', 'ON', 42.9020, -78.9155, .006),
 ('buffalo-peace-bridge', 'Buffalo / Peace Bridge', 'New York', 'NY', 42.9032, -78.8979, .007),
]

# Bounded slices around mapped state/international road approaches. These are source windows,
# not statements about port access, border crossing hours or current conditions.
AREAS += [
 ('peace-bridge-crossing', 'Peace Bridge / US approach', 'New York', 'NY', 42.9061, -78.9060, .0055),
 ('derby-line-vt', 'Derby Line', 'Vermont', 'VT', 45.0001, -72.1003, .0052),
 ('stanstead-qc', 'Stanstead', 'Quebec', 'QC', 45.0080, -72.0965, .0055),
 ('nogales-arizona', 'Nogales / Arizona approach', 'Arizona', 'AZ', 31.3374, -110.9416, .0057),
 ('nogales-sonora', 'Nogales / Sonora approach', 'Sonora', 'SON', 31.3302, -110.9431, .0057),
 ('bristol-virginia', 'Bristol / Virginia streets', 'Virginia', 'VA', 36.6005, -82.1828, .005),
 ('texarkana-west-grid', 'Texarkana / West grid', 'Texas', 'TX', 33.4305, -94.0594, .0042),
 ('texarkana-texas-grid', 'Texarkana / Texas grid', 'Texas', 'TX', 33.4305, -94.0515, .0042),
 ('texarkana-arkansas-grid', 'Texarkana / Arkansas grid', 'Arkansas', 'AR', 33.4305, -94.0438, .0042),
 ('texarkana-east-grid', 'Texarkana / East grid', 'Arkansas', 'AR', 33.4305, -94.0360, .0042),
 ('charlottetown-pe', 'Charlottetown', 'Prince Edward Island', 'PE', 46.2351, -63.1269),
 ('whitehorse-yt', 'Whitehorse', 'Yukon', 'YT', 60.7212, -135.0568),
 ('yellowknife-nt', 'Yellowknife', 'Northwest Territories', 'NT', 62.4540, -114.3718),
 ('hermosillo-son', 'Hermosillo', 'Sonora', 'SON', 29.0729, -110.9559),
 ('chihuahua-city', 'Chihuahua', 'Chihuahua', 'CHH', 28.6353, -106.0889),
]

def write_jsonl(p,rows):p.write_bytes(gzip.compress(b'\n'.join(enc(v) for v in rows)))
def build(area):
 slug,city,state,abbr,lat,lon=area[:6]; id=slug+'-center';out=DEST/(id+'.json');
 if (out.exists() or (DEST/(id+'.wnz')).exists()) and not os.getenv('REFRESH'):return
 span=area[6] if len(area)>6 else .0045; box=[round(lon-span/math.cos(math.radians(lat)),6),round(lat-span,6),round(lon+span/math.cos(math.radians(lat)),6),round(lat+span,6)]
 import urllib.parse
 url='https://api.openstreetmap.org/api/0.6/map.json?bbox='+','.join(map(str,box)); req=urllib.request.Request(url,headers={'User-Agent':'WatchNav/26 neighborhood snapshot','Accept':'application/json'});
 try:
  with urllib.request.urlopen(req,timeout=35) as res:raw=res.read(12_000_001)
 except Exception:
  ov=f'{box[1]},{box[0]},{box[3]},{box[2]}'
  q=f'[out:json][timeout:60];(way["highway"]({ov});way["building"]({ov});way["building:part"]({ov});node["addr:housenumber"]["addr:street"]({ov});relation["type"="restriction"]({ov}););(._;>;);out body;'
  oreq=urllib.request.Request('https://overpass-api.de/api/interpreter',data=urllib.parse.urlencode({'data':q}).encode(),headers={'User-Agent':'WatchNav/26 neighborhood snapshot','Accept':'application/json'})
  url='https://overpass-api.de/api/interpreter?'+urllib.parse.urlencode({'data':q})
  with urllib.request.urlopen(oreq,timeout=35) as res:raw=res.read(12_000_001)  # public Overpass measured at 43 s for a 1 km² excerpt under load; 40 s was timing out
 if len(raw)>12_000_000:raise ValueError('area exceeds import budget')
 elements=json.loads(raw)['elements']; nodes={e['id']:e for e in elements if e['type']=='node'}; ways=[];addresses=[];restrictions=[];buildings=[]
 complexids={m['ref'] for e in elements if e['type']=='relation' and e.get('tags',{}).get('type')=='multipolygon' for m in e.get('members',[]) if m['type']=='way'}
 for e in elements:
  t=e.get('tags',{});num=t.get('addr:housenumber');street=t.get('addr:street')
  if e['type']=='node' and num and street and box[0]<=e['lon']<=box[2] and box[1]<=e['lat']<=box[3]:addresses.append(dict(osmNodeId=e['id'],number=num,street=street,city=t.get('addr:city',''),postcode=t.get('addr:postcode',''),lat=e['lat'],lon=e['lon']))
  if e['type']=='relation' and t.get('type')=='restriction':restrictions.append(dict(restriction=t.get('restriction:motorcar',t.get('restriction')),conditional=t.get('restriction:conditional'),except_=t.get('except',''),members=[dict(type=m['type'][0],role=m['role'],ref=m['ref']) for m in e['members']]))
  if e['type']!='way' or not e.get('nodes') or not all(n in nodes for n in e['nodes']):continue
  n=e['nodes'];c=[round(nodes[i][axis]*1e7) for i in n for axis in ('lat','lon')]
  if t.get('highway') in CLASSES and not any(t.get(k) in ('private','no','emergency','customers','delivery','destination') for k in ['access','motor_vehicle','motorcar','vehicle']) and not any('conditional' in k for k in t):
   ways.append(dict(id=e['id'],hw=t['highway'],n=n,c=c,**{k:t.get(k,'') for k in ['name','ref','oneway','maxspeed','junction']}))
  if e['id'] not in complexids and n[0]==n[-1] and 4<=len(n)<=250 and (t.get('building') not in (None,'no') or t.get('building:part') not in (None,'no')):
   buildings.append([e['id'],{k:v for k,v in t.items() if k in ['building','building:part','height','building:levels','est_height','min_height','roof:height','building:min_level']},c]);
 if not ways:raise ValueError('no motor ways')
 for r in restrictions:r['except']=r.pop('except_')
 with tempfile.TemporaryDirectory(prefix='watchnav-neighborhood-') as temp:
  root=Path(temp); wd=root/'data/geofabrik'/id;wd.mkdir(parents=True);rd=root/'public/routing';rd.mkdir(parents=True)
  write_jsonl(wd/'ways.jsonl.gz',ways);write_jsonl(wd/'addresses.jsonl.gz',addresses);write_jsonl(wd/'restrictions.jsonl.gz',restrictions)
  (wd/'stats.json').write_bytes(enc(dict(source='OSM_API_NEIGHBORHOOD',sourceSha256=sha(raw))));(wd/'milestones.json').write_text('[]');(wd/'openings.json').write_text('[]');env={**os.environ,'WATCHNAV_BUILD_ROOT':temp}
  subprocess.run(['node',str(ROOT/'scripts/geofabrik/build-graph.mjs'),id],env=env,check=True,stdout=subprocess.DEVNULL)
  if addresses:subprocess.run(['node',str(ROOT/'scripts/geofabrik/build-address-pack.mjs'),id],env=env,check=True,stdout=subprocess.DEVNULL)
  meta=json.loads((rd/'index.json').read_text())['regions'][0]; meta.update(dict(city=city,state=state,abbr=abbr,scope='neighborhood',bounds=box,center=[lat,lon],sourceUrl=url,fetchedAt=datetime.now(timezone.utc).isoformat(),buildings=len(buildings)))
  # Keep the original JSON objects and integer coordinates exactly recoverable; raw DEFLATE decodes on watchOS.
  compressor=zlib.compressobj(9,zlib.DEFLATED,-15);footbytes=compressor.compress(enc(buildings))+compressor.flush();meta.update(dict(sceneFile=id+'.footprints.bin',sceneBytes=len(footbytes),sceneSha256=sha(footbytes)))
  data={'meta':meta,'graph':b64((rd/meta['file']).read_bytes()),'address':b64((rd/meta['addrFile']).read_bytes()) if addresses else None,'scene':b64(footbytes)}
  if len(enc(data))>350000:raise ValueError('snapshot exceeds per-area budget')
  out.write_bytes(enc(data));print(city,meta['ways'],'ways',len(addresses),'addresses',len(buildings),'footprints',flush=True)
for a in AREAS:
 if len(sys.argv)>1 and a[0] not in sys.argv[1:]:continue
 try:build(a);time.sleep(.4)
 except Exception as e:print('NOT IMPORTED',a[0],str(e),flush=True)
def _meta(p):
 b=p.read_bytes()
 if b[:4]==b'WNZ1':  # WNZ1 container (see src/lib/shardContainer.ts): u32 LE meta length + raw-DEFLATE JSON {m,o,x}
  n=int.from_bytes(b[4:8],'little');return json.loads(zlib.decompress(b[8:8+n],-15))['m']
 return json.loads(b)['meta']
_ids={}
for p in sorted(list(DEST.glob('*.json'))+list(DEST.glob('*.wnz'))):_ids.setdefault(p.stem,p)
index=[_meta(_ids[k]) for k in sorted(_ids)];(ROOT/'public/neighborhoods.json').write_bytes(enc(index))
def region_present(row):
 directory=ROOT/'public/routing';file=Path(row.get('file',''))
 if file.name!=str(file) or not file.name.endswith(('.graph.bin','.graph.deflate')):return False
 file=directory/file
 try:
  if not file.is_file() or file.stat().st_size!=row.get('bytes'):return False
  with file.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()==row.get('sha256')
 except OSError:return False
p=ROOT/'public/routing/index.json';r=json.loads(p.read_bytes())
r['regions']=[dict(row,installed=region_present(row),originCatalogFlag=row.get('originCatalogFlag',row.get('installed',False))) for row in r['regions'] if row.get('scope')!='neighborhood']+index
p.write_text(json.dumps(r,indent=2)+'\n')
print('Published',len(index),'neighborhood shards;',sum(v.get('installed', False) for v in r['regions'] if v.get('scope')!='neighborhood'),'hash-verified regional graphs retained.')
