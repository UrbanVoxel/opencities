# Bursa

The ordinary city covers the central districts. The opening view faces Ulu Cami, with Koza Han to the east. Keep the four rows of five domes aligned to the hall, whose footprint is rotated relative to north. The courtyard mosque inside Koza Han has its own map ID. The two stops are close enough that a visitor can reach both on the same approach.

The tile has no building IDs. In the first primitive of the linked tile 38, these are the zero-based triangle ranges, excluding the end of each range.

| Model | Ranges |
| --- | --- |
| Ulu Cami | 110399–119584, 123448–124260 |
| Koza Han | 99364–108698, 121496–122826, 124709–129709, 130909–131055 |
| Koza Han Mescidi | 108698–110286, 122826–122950, 129709–130909 |

The old sections would cover the new models. Keep the inn hollow so a tap in the courtyard can find the mosque. Check the downhill doors from the north when fitting the base to the map's terrain.

## Full model preview

On `bursa-full-native`, the site uses the [435 original tiles](https://github.com/UrbanVoxel/opencities/tree/1764920c7b2f7f207fdeeaaafd5efc84ebd3de14) as the visible city. UrbanVoxel licensed the meshes and vertex colors under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Map data © OpenStreetMap contributors and Overture Maps Foundation and contributors, ODbL 1.0 where applicable. See the [source notice](https://github.com/UrbanVoxel/opencities/blob/1764920c7b2f7f207fdeeaaafd5efc84ebd3de14/LICENSE.md).

The viewer aligns the export to local east and south in metres, adjusts the vertex palette for the viewer and streams nearby tiles. A reduced color image and elevation grid cover distant areas. The regular city still supplies addresses, streets, facts and tour stops. Its 6.2 km reach is smaller than the mesh footprint. A click uses the first visible triangle, with the ranges above taking priority over proximity to a mapped footprint. Other matches are approximate. A building without a matching footprint shows its tile number and coordinates.

Walking starts in the Koza Han courtyard. The street map can also take someone to an outer district. A spatial index of the loaded triangles supplies pavement height, roof landings, wall contacts and camera clearance. The original terrain is clipped along the outer boundary, so some kilometre squares have only partial coverage.

The site can fetch each GLB through a rewrite pinned to the source commit. To regenerate the overview and use a local copy instead, run `node site/scripts/bursa.mjs <archive-directory> --mirror` from the repository root with the archive's manifest, checksum file and original folder structure. The mirror is ignored by Git. Run `node --test site/tests/bursa.test.mjs` with the mirror present to check every digest, triangle count and ground target, then try the courtyard and an outlying building in the running site.
