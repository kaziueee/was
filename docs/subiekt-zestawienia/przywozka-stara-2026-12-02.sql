SELECT t.tw_Symbol AS Symbol, t.tw_Nazwa AS Nazwa, t.tw_PodstKodKresk AS EAN,
  (k.st_Stan - k.st_StanRez) * -1 AS Braki,
  m.mag_dost AS MAG,
  CASE WHEN m.mag_dost < (k.st_Stan - k.st_StanRez) * -1 THEN m.mag_dost ELSE (k.st_Stan - k.st_StanRez) * -1 END AS Przywiezc
FROM tw__Towar t
JOIN (SELECT st_TowId, SUM(st_Stan) AS st_Stan, SUM(st_StanRez) AS st_StanRez FROM tw_Stan WHERE st_MagId IN (4, 5, 8) GROUP BY st_TowId) k
  ON k.st_TowId = t.tw_Id
JOIN (SELECT st_TowId, SUM(st_Stan - st_StanRez) AS mag_dost FROM tw_Stan WHERE st_MagId = 1 GROUP BY st_TowId) m
  ON m.st_TowId = t.tw_Id
WHERE (k.st_Stan - k.st_StanRez) < 0
  AND m.mag_dost > 0
  AND EXISTS (SELECT 1 FROM dok__Dokument d JOIN dok_Pozycja p ON p.ob_DokHanId = d.dok_Id
              WHERE p.ob_TowId = t.tw_Id AND d.dok_Typ = 16 AND d.dok_Status = 7 AND d.dok_MagId IN (4, 5)
                AND d.dok_DataWyst >= GETDATE() - 10)
ORDER BY t.tw_Symbol