/// <reference path="../pb_data/types.d.ts" />
// Finish FDT — langkah baru "OTDR core keluar ke FAT":
//   purpose "fdt_otdr" : foto layar OTDR yang diukur dari FDT menuju satu FAT.
//   photos.asset  = titik FDT (jarak GPS dicek ke FDT, seperti foto FDT lain)
//   photos.fat    = FAT tujuan yang diukur
//   photos.seq    = nomor core (1 atau 2) pada FAT tersebut
//   photos.length_km / loss_db = panjang & redaman link sesuai layar OTDR

migrate((app) => {
  const assets = app.findCollectionByNameOrId("assets")
  const photos = app.findCollectionByNameOrId("photos")
  photos.fields.getByName("purpose").values = ["opm_port", "fat_finish", "fdt_feeder", "fdt_finish", "fdt_opm", "fdt_otdr"]
  photos.fields.add(new RelationField({ name: "fat", collectionId: assets.id, maxSelect: 1 }))
  photos.fields.add(new NumberField({ name: "length_km", min: 0 }))
  photos.fields.add(new NumberField({ name: "loss_db", min: 0 }))
  app.save(photos)
}, (app) => {
  const photos = app.findCollectionByNameOrId("photos")
  photos.fields.getByName("purpose").values = ["opm_port", "fat_finish", "fdt_feeder", "fdt_finish", "fdt_opm"]
  photos.fields.removeByName("fat")
  photos.fields.removeByName("length_km")
  photos.fields.removeByName("loss_db")
  app.save(photos)
})
