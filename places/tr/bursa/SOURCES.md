# Bursa

## OpenCities map

- Buildings, streets, parks, water and mapped trees © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL 1.0. The builder used [Geofabrik's Türkiye extract](https://download.geofabrik.de/europe/turkey.html).
- Ground heights from [Mapzen Terrain Tiles hosted by AWS](https://github.com/tilezen/joerd/blob/master/docs/attribution.md). See the linked notices for the contributing datasets.

## Ulu Cami and Koza Han

[Bursa 3D models, tile 38](https://github.com/UrbanVoxel/opencities/blob/1764920c7b2f7f207fdeeaaafd5efc84ebd3de14/edges/models/38.glb) © UrbanVoxel. The original mesh geometry and vertex colors are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See the [archive notice](https://github.com/UrbanVoxel/opencities/blob/1764920c7b2f7f207fdeeaaafd5efc84ebd3de14/LICENSE.md). Underlying map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [Overture Maps Foundation and contributors](https://docs.overturemaps.org/attribution/), [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) where applicable.

The three meshes were separated from the tile, aligned to the map, fitted to the slope, assigned materials using their vertex colors and converted with `npm run landmark`. Heights are estimates from the models.

- Ulu Cami follows its [mapped footprint](https://www.openstreetmap.org/way/26434413). The [municipal description](https://alanbaskanligi.bursa.bel.tr/ulu-cami/) documents the hall, 20 domes and two minarets.
- The [two-storey inn](https://www.openstreetmap.org/relation/1018973) surrounds [Koza Han Mescidi](https://www.openstreetmap.org/way/1271698329). See the [local culture directorate's account of the inns](https://bursa.ktb.gov.tr/TR-70239/hanlar.html).
- The shapes of all three are based on UrbanVoxel's own photographs. Nothing was copied or traced from Google, Apple, Bing, Yelp or Tripadvisor, as the author [confirmed on December 28, 2026](https://github.com/william-wei-zhu/opencities/pull/852).
