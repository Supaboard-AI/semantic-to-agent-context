/** What `extract` hands to `normalize`: the documents' XML text, plus Metadata API facts. */

export const FORMAT_FILES = "tableau-files";
export const FORMAT_API = "tableau-api";

export interface TableauDocument {
  /** A file path relative to the input, or `datasources/<luid>` / `workbooks/<luid>` on the API. */
  path: string;
  kind: "tds" | "twb";
  /** The published data source's name: the REST name, or the file's base name. */
  name: string;
  xml: string;
}

/** One published data source as the Metadata API sees it (API input only). */
export interface CatalogDatasource {
  luid: string;
  name: string;
  description?: string;
  project?: string;
  certified: boolean;
  certification_note?: string;
  warnings: string[];
  has_user_reference: boolean;
  fields: CatalogField[];
}

export interface CatalogField {
  name: string;
  description?: string;
  /** From the catalog's column, when the field has none of its own. */
  inherited_description?: string;
  /** How many sheets use the field. */
  sheets?: number;
}

export interface TableauPayload {
  documents: TableauDocument[];
  catalog?: CatalogDatasource[];
}
