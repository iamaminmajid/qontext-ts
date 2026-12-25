import { Http, type ClientOptions } from './http.ts'
import { Files } from './resources/files.ts'
import { Folders } from './resources/folders.ts'
import { Search } from './resources/search.ts'

export class Qontext {
  readonly files: Files
  readonly folders: Folders
  readonly search: Search

  constructor(options: ClientOptions = {}) {
    const http = new Http(options)
    this.files = new Files(http)
    this.folders = new Folders(http)
    this.search = new Search(http)
  }
}
