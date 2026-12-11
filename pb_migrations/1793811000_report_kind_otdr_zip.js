/// <reference path="../pb_data/types.d.ts" />
// Jenis laporan "otdr_zip": ZIP foto OTDR core keluar ke FAT (folder per line,
// nama file = kode FAT + core). File laporan boleh berupa ZIP selain PDF.
migrate((app) => {
  const c = app.findCollectionByNameOrId("reports")
  c.fields.getByName("kind").values = ["opm", "fat_finish", "manajemen", "atp_form", "fdt_finish", "otdr_zip"]
  const f = c.fields.getByName("file")
  f.mimeTypes = ["application/pdf", "application/zip", "application/x-zip-compressed"]
  f.maxSize = 80 * 1024 * 1024
  app.save(c)
}, (app) => {
  const c = app.findCollectionByNameOrId("reports")
  c.fields.getByName("kind").values = ["opm", "fat_finish", "manajemen", "atp_form", "fdt_finish"]
  const f = c.fields.getByName("file")
  f.mimeTypes = ["application/pdf"]
  f.maxSize = 20 * 1024 * 1024
  app.save(c)
})
