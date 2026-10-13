"""
The SeedLink source catalog — every public server worth trying.

Three tiers:

  global    multi-network archives that carry other people's data too
            (EarthScope, GEOFON, ORFEUS ODC).  These are the big ones.
  eida      the 13 European Integrated Data Archive nodes.  Each is a
            national/regional archive but all speak the same protocol and
            together they cover most of Europe plus a lot of global
            temporary deployments.
  national  single-country or single-observatory servers.  Coverage here is
            patchy and hostnames rot, so entries are *candidates*: the
            discovery sweep is what decides whether they exist.

The `near_ve` flag marks sources whose footprint plausibly reaches Venezuela
or the southern Caribbean.  Those are the ones that matter for the original
question, so the sweep reports on them separately.

Everything here is a guess until discover.py has actually connected to it.
Do not trust a hostname in this file that has not been probed.

---

Ported from `D:/dev/gq-countdown-cn/slagg/catalog.py` (AGPL-3.0, byte-identical
licence). Body unchanged; see `node/slagg/__init__.py` for what the VREM port
changes and why. Stdlib only — Python 3.9+.
"""

from __future__ import annotations

# port 18000 is plain SeedLink; 18500 is SeedLink over TLS.
SOURCES: list[dict] = [
    # ------------------------------------------------------------------
    # Global aggregators
    # ------------------------------------------------------------------
    {"id": "earthscope", "host": "rtserve.earthscope.org", "port": 18000,
     "tier": "global", "operator": "EarthScope / NSF SAGE",
     "note": "the successor to IRIS DMC; largest public inventory",
     "default": True},

    {"id": "iris-legacy", "host": "rtserve.iris.washington.edu", "port": 18000,
     "tier": "global", "operator": "IRIS DMC (legacy hostname)",
     "note": "old name for the same service; still resolves",
     "alias_of": "earthscope"},

    {"id": "geofon", "host": "geofon.gfz.de", "port": 18000,
     "tier": "global", "operator": "GEOFON, GFZ Potsdam",
     "note": "the reference SeedLink implementation lives here",
     "default": True},

    {"id": "geofon-alt", "host": "geofon.gfz-potsdam.de", "port": 18000,
     "tier": "global", "operator": "GEOFON, GFZ Potsdam",
     "note": "alternate hostname for the same service",
     "alias_of": "geofon"},

    {"id": "orfeus-odc", "host": "eida.orfeus-eu.org", "port": 18000,
     "tier": "global", "operator": "ORFEUS Data Center / KNMI",
     "note": "European-Mediterranean aggregate", "default": True},

    {"id": "gfz-eida", "host": "eida.gfz-potsdam.de", "port": 18000,
     "tier": "global", "operator": "GFZ Potsdam",
     "note": "GFZ's EIDA node, same machine as geofon",
     "alias_of": "geofon"},

    # ------------------------------------------------------------------
    # EIDA nodes
    # ------------------------------------------------------------------
    {"id": "knmi", "host": "eida.knmi.nl", "port": 18000,
     "tier": "eida", "operator": "KNMI / ODC",
     "note": "Netherlands — resolves, but nothing answers on any port from here"},

    {"id": "eposfr", "host": "rtserve.resif.fr", "port": 18000,
     "tier": "eida", "operator": "EPOS-FR / RESIF",
     "note": "France — the documented eida.resif.fr no longer resolves; "
             "rtserve.resif.fr does but is filtered from here"},

    {"id": "ingv", "host": "eida.ingv.it", "port": 18000,
     "tier": "eida", "operator": "INGV",
     "note": "Italy, MedNet — host up on 443, port 18000 filtered"},

    {"id": "sed", "host": "eida.ethz.ch", "port": 18000,
     "tier": "eida", "operator": "SED / ETH Zurich",
     "note": "Switzerland — host up on 443, port 18000 filtered"},

    {"id": "bgr", "host": "eida.bgr.de", "port": 18000,
     "tier": "eida", "operator": "BGR", "note": "Germany, known v3.3 server",
     "default": True},

    {"id": "lmu", "host": "eida.lmu.de", "port": 18000,
     "tier": "eida", "operator": "LMU Munich",
     "note": "BayernNetz — hostname does not resolve"},

    {"id": "niep", "host": "eida.niep.ro", "port": 18000,
     "tier": "eida", "operator": "NIEP",
     "note": "Romania — hostname does not resolve"},

    {"id": "koeri", "host": "rtserve.koeri.boun.edu.tr", "port": 18000,
     "tier": "eida", "operator": "KOERI / Bogazici", "note": "Turkey — "
     "the eida.* hostname refuses 18000; the rtserve.* one is open"},

    {"id": "noa", "host": "eida.gein.noa.gr", "port": 18000,
     "tier": "eida", "operator": "NOA",
     "note": "Greece — host up on 443, port 18000 filtered"},

    {"id": "norsar", "host": "eida.uib.no", "port": 18000,
     "tier": "eida", "operator": "UIB / NORSAR",
     "note": "Norway — eida.norsar.no does not resolve; eida.uib.no does "
             "but is filtered from here"},

    {"id": "icgc", "host": "eida.icgc.cat", "port": 18000,
     "tier": "eida", "operator": "ICGC",
     "note": "Catalonia, Spain — hostname does not resolve"},

    {"id": "bgs", "host": "eida.bgs.ac.uk", "port": 18000,
     "tier": "eida", "operator": "BGS",
     "note": "United Kingdom — resolves, port 18000 refused"},

    {"id": "oca", "host": "eida.oca.eu", "port": 18000,
     "tier": "eida", "operator": "OCA / Geoazur",
     "note": "France, Nice — hostname does not resolve"},

    {"id": "ipgp", "host": "volobsis.ipgp.fr", "port": 18000,
     "tier": "eida", "operator": "IPGP",
     "note": "France, Paris — host up on 443, port 18000 filtered"},

    # ------------------------------------------------------------------
    # National / regional — candidates, may not resolve
    # ------------------------------------------------------------------
    {"id": "rsn-cr", "host": "rsn.ucr.ac.cr", "port": 18000,
     "tier": "national", "operator": "RSN, Universidad de Costa Rica",
     "note": "Costa Rica", "near_ve": True},

    {"id": "rsbr", "host": "moho.iag.usp.br", "port": 18000,
     "tier": "national", "operator": "RSBR / IAG-USP",
     "note": "Brazil", "near_ve": True},

    {"id": "osop", "host": "osop.com.pa", "port": 18000,
     "tier": "national", "operator": "OSOP",
     "note": "Panama", "near_ve": True},

    {"id": "uwi-src", "host": "rtserve.uwiseismic.com", "port": 18000,
     "tier": "national", "operator": "UWI Seismic Research Centre",
     "note": "Trinidad and the Lesser Antilles — closest network to Venezuela",
     "near_ve": True},

    {"id": "uwi-src-alt", "host": "seedlink.uwiseismic.com", "port": 18000,
     "tier": "national", "operator": "UWI Seismic Research Centre",
     "note": "alternate hostname", "near_ve": True},

    {"id": "sgc-co", "host": "seedlink.sgc.gov.co", "port": 18000,
     "tier": "national", "operator": "Servicio Geologico Colombiano",
     "note": "Colombia", "near_ve": True},

    {"id": "funvisis", "host": "seedlink.funvisis.gob.ve", "port": 18000,
     "tier": "national", "operator": "FUNVISIS",
     "note": "Venezuela — expected to fail, but worth one attempt",
     "near_ve": True},

    {"id": "ssn-mx", "host": "seedlink.ssn.unam.mx", "port": 18000,
     "tier": "national", "operator": "SSN / UNAM", "note": "Mexico"},

    {"id": "geonet-nz", "host": "link.geonet.org.nz", "port": 18000,
     "tier": "national", "operator": "GeoNet / GNS Science",
     "note": "New Zealand", "default": True},

    {"id": "geonet-nz-alt", "host": "rtserve.geonet.org.nz", "port": 18000,
     "tier": "national", "operator": "GeoNet / GNS Science",
     "note": "alternate hostname"},

    {"id": "auspass", "host": "auspass.edu.au", "port": 18000,
     "tier": "national", "operator": "AusPass",
     "note": "Australia — the rtserve.* prefix does not resolve here",
     "default": True},

    {"id": "ga-au", "host": "seedlink.ga.gov.au", "port": 18000,
     "tier": "national", "operator": "Geoscience Australia",
     "note": "Australia"},

    {"id": "nrcan-ca", "host": "seedlink.nrcan.gc.ca", "port": 18000,
     "tier": "national", "operator": "Natural Resources Canada",
     "note": "Canada"},

    {"id": "igp-pe", "host": "seedlink.igp.gob.pe", "port": 18000,
     "tier": "national", "operator": "IGP", "note": "Peru"},

    {"id": "csn-cl", "host": "seedlink.sismologia.cl", "port": 18000,
     "tier": "national", "operator": "CSN, Universidad de Chile",
     "note": "Chile"},

    {"id": "inpres-ar", "host": "seedlink.inpres.gob.ar", "port": 18000,
     "tier": "national", "operator": "INPRES", "note": "Argentina"},

    {"id": "igepn-ec", "host": "seedlink.igepn.edu.ec", "port": 18000,
     "tier": "national", "operator": "IG-EPN", "note": "Ecuador"},

    {"id": "bmkg-id", "host": "seedlink.bmkg.go.id", "port": 18000,
     "tier": "national", "operator": "BMKG", "note": "Indonesia"},

    {"id": "fmi-fi", "host": "seedlink.fmi.fi", "port": 18000,
     "tier": "national", "operator": "FMI", "note": "Finland"},

    {"id": "igcas-cz", "host": "seedlink.ig.cas.cz", "port": 18000,
     "tier": "national", "operator": "Institute of Geophysics, CAS",
     "note": "Czech Republic"},

    {"id": "emsc", "host": "seedlink.emsc-csem.org", "port": 18000,
     "tier": "national", "operator": "EMSC", "note": "Euro-Mediterranean"},

    {"id": "unavco", "host": "eida.unavco.org", "port": 18000,
     "tier": "national", "operator": "UNAVCO (now EarthScope)",
     "note": "US, mostly GPS/notched"},

    {"id": "utexas", "host": "seedlink.ig.utexas.edu", "port": 18000,
     "tier": "national", "operator": "UTIG", "note": "Texas"},
]


def by_id(src_id: str) -> dict | None:
    for s in SOURCES:
        if s["id"] == src_id:
            return s
    return None


def near_venezuela() -> list[dict]:
    """Sources whose footprint could plausibly reach Venezuela."""
    return [s for s in SOURCES if s.get("near_ve")]


def default_seedlink_sources() -> list[dict]:
    """
    The entries worth running out of the box.

    Only one hostname per physical service — the alias_of entries point at
    machines already covered, and pulling the same data twice would just be
    dropped by the hub's duplicate suppression after burning the bandwidth.
    """
    return [s for s in SOURCES if s.get("default")]


# ---------------------------------------------------------------------------
# FDSN dataselect sources
# ---------------------------------------------------------------------------
#
# Not every network worth having is reachable over SeedLink. Raspberry Shake
# runs a public SeedLink but filters ports 18000 and 18001 from this network,
# while its FDSN dataselect on 443 answers fine. So the aggregator polls it
# instead and injects the miniSEED it gets back.
#
# This is the one place the original question is actually answered: there is a
# live seismic station in Caracas, ~6 km from home, and this is how to get it.

FDSN_SOURCES: list[dict] = [
    {
        "id": "shake-ve",
        "label": "Raspberry Shake — Venezuela",
        "base": "https://data.raspberryshake.org/fdsnws/dataselect/1/query",
        # Shake 4D units carry EHZ plus EN[ENZ] rather than EH[ENZ], so both
        # families have to be asked for or half the channels go missing.
        "channels": "EH?,EN?,HN?,BH?",
        "location": "*",
        "note": "citizen-science accelerometers; the only live in-country "
                "waveforms available at all",
        # Active as of 2026-10-12 per the FDSN station service. R1818 is the
        # one that matters: Caracas, 10.4775 / -66.8276.
        "stations": [
            ("AM", "R1818"),  # Caracas       10.4775  -66.8276
            ("AM", "R3E31"),  # E Venezuela   10.5045  -61.3814
            ("AM", "R20CF"),  # W Venezuela    7.1622  -72.6578
            ("AM", "R2BD1"),  # NW Venezuela   7.7568  -73.4205
            ("AM", "R60C6"),  # W Venezuela    7.1351  -73.1166
            ("AM", "R7676"),  # W Venezuela    7.1351  -73.1167
            ("AM", "R421B"),  # SW Venezuela   6.4955  -72.5836
            ("AM", "R5D04"),  # SW Venezuela   6.4955  -72.5836
            ("AM", "R6789"),  # C Venezuela    4.2703  -73.5107
            ("AM", "R6F79"),  # Orinoco        6.8108  -58.1494
        ],
    },
]


def fdsn_by_id(source_id: str) -> dict | None:
    for s in FDSN_SOURCES:
        if s["id"] == source_id:
            return s
    return None
