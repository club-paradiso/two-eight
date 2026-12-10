const en = {
  title: 'Library',
  importAction: 'Import',

  emptyTitle: 'Nothing in your library yet',
  emptyBody:
    'Each choreography you learn becomes a project here, with its videos, sections, counts and practice history. Start with a video from your device or a YouTube link.',
  emptyAction: 'Import a video',
  emptyPrivacy: 'Videos from your device stay on this device.',

  loadErrorTitle: 'Your library could not be read',
  loadErrorBody: 'Your projects are stored on this device and have not been changed. Try again, or reload the page.',

  // Toolbar
  collectionsLabel: 'Collections',
  allProjects: 'All',
  newCollection: 'New collection',
  searchLabel: 'Search projects',
  searchPlaceholder: 'Title, artist, tag, notes…',
  clearSearch: 'Clear search',
  sortLabel: 'Sort by',
  sort: {
    practiced: 'Recently practiced',
    added: 'Recently added',
    title: 'Title A–Z',
    progress: 'Progress',
  },
  filtersLabel: 'Filters',
  favoritesOnly: 'Favorites only',
  statusLabel: 'Status',
  anyStatus: 'Any status',
  sourceLabel: 'Video type',
  anySource: 'Any video',
  tagLabel: 'Tag',
  anyTag: 'Any tag',

  // Results
  count: { one: '{n} project', other: '{n} projects' },
  countFiltered: '{n} of {total} projects',
  clearFilters: 'Clear filters',
  noResultsTitle: 'No projects match',
  noResultsBody: 'Try another search, or clear the filters to see everything.',
  emptyCollectionTitle: 'This collection is empty',
  emptyCollectionBody: 'Open a project’s menu and choose “Add to collection”.',
  deleteCollection: 'Delete collection',

  // Item
  favorite: 'Favorite: {title}',
  actionsFor: 'Actions for {title}',
  noVideo: 'No video yet',
  lastPracticed: 'Practiced {when}',
  practicedJustNow: 'Practiced just now',
  notPracticed: 'Not practiced yet',
  practiced: '{time} practiced',
  sectionsDone: '{done}/{total} sections done',
  sectionsProgress: 'Sections done in {title}',
  noSections: 'No sections yet',
  difficulty: 'Difficulty {n}/5',
  member: 'Member: {name}',
  moreTags: '+{n}',
  tagsLabel: 'Tags',

  // Item menu
  menu: {
    open: 'Open',
    edit: 'Edit details',
    addVideo: 'Add a video',
    collections: 'Add to collection',
    duplicate: 'Duplicate',
    delete: 'Delete',
  },

  // Duplicate (duplicateProject puts a space between the title and this suffix)
  copySuffix: '(copy)',
  duplicated: 'Duplicated as “{title}”. Practice history stays with the original.',

  // Edit details
  edit: {
    title: 'Edit details',
    saved: 'Details saved.',
    fields: {
      title: 'Title',
      songTitle: 'Song',
      artist: 'Artist',
      album: 'Album',
      genre: 'Genre',
      targetMember: 'Member you are learning',
      difficulty: 'Difficulty',
      tags: 'Tags',
      status: 'Status',
      notes: 'Notes',
    },
    hints: {
      targetMember: 'For group choreography. Leave it empty otherwise.',
      difficulty: 'Your own rating. Leave it at “None” if you would rather not rate it.',
      tags: 'Press Enter or type a comma to add a tag.',
    },
    tagPlaceholder: 'Add a tag',
    removeTag: 'Remove tag {tag}',
    errors: {
      required: 'Enter a title.',
      tooLong: 'Keep it to {n} characters or fewer.',
      tagTooLong: 'Each tag can be up to {n} characters.',
      tooManyTags: 'Up to {n} tags.',
    },
  },

  // Delete project
  remove: {
    title: 'Delete “{title}”?',
    action: 'Delete project',
    base: 'The project and everything saved in it are deleted: sections, count grids, bookmarks and key frames.',
    files: {
      one: 'The video file stored on this device for it is removed too.',
      other: 'The {n} video files stored on this device for it are removed too.',
    },
    filesSized: {
      one: 'The video file stored on this device for it ({size}) is removed too.',
      other: 'The {n} video files stored on this device for it ({size}) are removed too.',
    },
    recordings: { one: 'That includes 1 of your recordings.', other: 'That includes {n} of your recordings.' },
    linked: 'Files you linked from a folder on your device stay where they are; only the link is removed.',
    sessions: {
      one: 'Its practice history (1 session, {time}) is deleted as well and no longer counts toward your totals.',
      other: 'Its practice history ({n} sessions, {time}) is deleted as well and no longer counts toward your totals.',
    },
    shared: '“{titles}” uses the same stored video file, so it will lose its video too.',
    final: 'This cannot be undone.',
    done: 'Deleted “{title}”.',
  },

  // Collections
  collections: {
    createTitle: 'New collection',
    createDescription: 'Group projects for a class, a showcase or a warm-up set.',
    nameLabel: 'Name',
    namePlaceholder: 'e.g. Saturday class',
    create: 'Create',
    created: 'Created “{name}”.',
    manageTitle: 'Add to collection',
    none: 'No collections yet. Create one below.',
    newLabel: 'New collection',
    createAndAdd: 'Create and add',
    added: 'Added to “{name}”.',
    removed: 'Removed from “{name}”.',
    deleteTitle: 'Delete the collection “{name}”?',
    deleteBody: {
      zero: 'Only the collection is removed. No projects are deleted.',
      one: 'Only the collection is removed. The 1 project in it stays in your library.',
      other: 'Only the collection is removed. The {n} projects in it stay in your library.',
    },
    deleteAction: 'Delete collection',
    deleted: 'Deleted the collection “{name}”. Its projects are still in your library.',
    errors: {
      required: 'Enter a name.',
      tooLong: 'Keep it to {n} characters or fewer.',
      duplicate: 'You already have a collection with this name.',
    },
  },

  errors: {
    save: 'Your changes could not be saved. Nothing was changed; try again.',
    favorite: 'Favorite could not be updated. Try again.',
    duplicate: 'The project could not be duplicated. Try again.',
    delete: 'The project could not be deleted. Try again; if it keeps failing, reload the page.',
    collection: 'The collection could not be updated. Try again.',
    gone: 'This project no longer exists. It may have been deleted in another tab.',
    quota: 'This device is out of storage space. Free some space, then try again.',
  },
};

const ko: typeof en = {
  title: '라이브러리',
  importAction: '가져오기',

  emptyTitle: '라이브러리가 아직 비어 있어요',
  emptyBody:
    '배우는 안무 하나하나가 여기 프로젝트로 모여요. 영상, 구간, 카운트, 연습 기록까지 함께요. 기기에 있는 영상이나 유튜브 링크로 시작해 보세요.',
  emptyAction: '영상 가져오기',
  emptyPrivacy: '기기에서 가져온 영상은 이 기기에만 저장돼요.',

  loadErrorTitle: '라이브러리를 불러오지 못했어요',
  loadErrorBody: '프로젝트는 이 기기에 그대로 저장돼 있어요. 다시 시도하거나 페이지를 새로고침해 보세요.',

  collectionsLabel: '컬렉션',
  allProjects: '전체',
  newCollection: '새 컬렉션',
  searchLabel: '프로젝트 검색',
  searchPlaceholder: '제목, 아티스트, 태그, 메모…',
  clearSearch: '검색어 지우기',
  sortLabel: '정렬',
  sort: {
    practiced: '최근 연습순',
    added: '최근 추가순',
    title: '제목순',
    progress: '진행률순',
  },
  filtersLabel: '필터',
  favoritesOnly: '즐겨찾기만',
  statusLabel: '상태',
  anyStatus: '모든 상태',
  sourceLabel: '영상 종류',
  anySource: '모든 영상',
  tagLabel: '태그',
  anyTag: '모든 태그',

  count: { one: '프로젝트 {n}개', other: '프로젝트 {n}개' },
  countFiltered: '프로젝트 {total}개 중 {n}개',
  clearFilters: '필터 지우기',
  noResultsTitle: '맞는 프로젝트가 없어요',
  noResultsBody: '다른 검색어를 써 보거나, 필터를 지우고 전체를 보세요.',
  emptyCollectionTitle: '이 컬렉션은 비어 있어요',
  emptyCollectionBody: '프로젝트 메뉴에서 ‘컬렉션에 담기’를 골라 보세요.',
  deleteCollection: '컬렉션 삭제',

  favorite: '{title} 즐겨찾기',
  actionsFor: '{title} 메뉴',
  noVideo: '영상 없음',
  lastPracticed: '{when} 연습',
  practicedJustNow: '방금 연습',
  notPracticed: '아직 연습 전',
  practiced: '{time} 연습',
  sectionsDone: '구간 {done}/{total} 완료',
  sectionsProgress: '{title} 구간 완료율',
  noSections: '구간 없음',
  difficulty: '난이도 {n}/5',
  member: '멤버: {name}',
  moreTags: '+{n}',
  tagsLabel: '태그',

  menu: {
    open: '열기',
    edit: '정보 편집',
    addVideo: '영상 추가',
    collections: '컬렉션에 담기',
    duplicate: '복제',
    delete: '삭제',
  },

  copySuffix: '(복사본)',
  duplicated: '‘{title}’ 프로젝트로 복제했어요. 연습 기록은 원래 프로젝트에 남아요.',

  edit: {
    title: '정보 편집',
    saved: '저장했어요.',
    fields: {
      title: '제목',
      songTitle: '곡 제목',
      artist: '아티스트',
      album: '앨범',
      genre: '장르',
      targetMember: '따라 하는 멤버',
      difficulty: '난이도',
      tags: '태그',
      status: '상태',
      notes: '메모',
    },
    hints: {
      targetMember: '그룹 안무일 때만 적어 두세요.',
      difficulty: '내가 느끼는 난이도예요. 매기고 싶지 않으면 ‘없음’으로 두세요.',
      tags: 'Enter를 누르거나 쉼표를 입력하면 태그가 추가돼요.',
    },
    tagPlaceholder: '태그 추가',
    removeTag: '{tag} 태그 지우기',
    errors: {
      required: '제목을 입력해 주세요.',
      tooLong: '{n}자 이내로 줄여 주세요.',
      tagTooLong: '태그는 하나에 {n}자까지 쓸 수 있어요.',
      tooManyTags: '태그는 {n}개까지 달 수 있어요.',
    },
  },

  remove: {
    title: '‘{title}’ 프로젝트를 삭제할까요?',
    action: '프로젝트 삭제',
    base: '프로젝트와 그 안에 저장한 구간, 카운트, 북마크, 키 프레임이 모두 삭제돼요.',
    files: {
      one: '이 기기에 저장된 영상 파일도 함께 지워져요.',
      other: '이 기기에 저장된 영상 파일 {n}개도 함께 지워져요.',
    },
    filesSized: {
      one: '이 기기에 저장된 영상 파일({size})도 함께 지워져요.',
      other: '이 기기에 저장된 영상 파일 {n}개({size})도 함께 지워져요.',
    },
    recordings: { one: '내 녹화 1개도 여기에 들어 있어요.', other: '내 녹화 {n}개도 여기에 들어 있어요.' },
    linked: '기기 폴더에서 연결한 파일은 그대로 두고, 연결만 끊어요.',
    sessions: {
      one: '연습 기록 1회({time})도 삭제돼서 전체 연습 시간에서 빠져요.',
      other: '연습 기록 {n}회({time})도 삭제돼서 전체 연습 시간에서 빠져요.',
    },
    shared: '‘{titles}’도 같은 영상 파일을 쓰고 있어서, 그 프로젝트도 영상을 잃게 돼요.',
    final: '되돌릴 수 없어요.',
    done: '‘{title}’ 프로젝트를 삭제했어요.',
  },

  collections: {
    createTitle: '새 컬렉션',
    createDescription: '수업, 공연, 워밍업처럼 묶어 두고 싶은 프로젝트를 모아요.',
    nameLabel: '이름',
    namePlaceholder: '예: 토요일 수업',
    create: '만들기',
    created: '‘{name}’ 컬렉션을 만들었어요.',
    manageTitle: '컬렉션에 담기',
    none: '아직 컬렉션이 없어요. 아래에서 만들어 보세요.',
    newLabel: '새 컬렉션',
    createAndAdd: '만들고 담기',
    added: '‘{name}’에 담았어요.',
    removed: '‘{name}’에서 뺐어요.',
    deleteTitle: '‘{name}’ 컬렉션을 삭제할까요?',
    deleteBody: {
      zero: '컬렉션만 지워져요. 삭제되는 프로젝트는 없어요.',
      one: '컬렉션만 지워지고, 안에 있던 프로젝트 1개는 라이브러리에 그대로 남아요.',
      other: '컬렉션만 지워지고, 안에 있던 프로젝트 {n}개는 라이브러리에 그대로 남아요.',
    },
    deleteAction: '컬렉션 삭제',
    deleted: '‘{name}’ 컬렉션을 삭제했어요. 프로젝트는 라이브러리에 그대로 있어요.',
    errors: {
      required: '이름을 입력해 주세요.',
      tooLong: '{n}자 이내로 줄여 주세요.',
      duplicate: '같은 이름의 컬렉션이 이미 있어요.',
    },
  },

  errors: {
    save: '변경 사항을 저장하지 못했어요. 바뀐 건 없으니 다시 시도해 주세요.',
    favorite: '즐겨찾기를 바꾸지 못했어요. 다시 시도해 주세요.',
    duplicate: '프로젝트를 복제하지 못했어요. 다시 시도해 주세요.',
    delete: '프로젝트를 삭제하지 못했어요. 다시 시도해 보고, 계속 안 되면 페이지를 새로고침해 주세요.',
    collection: '컬렉션을 바꾸지 못했어요. 다시 시도해 주세요.',
    gone: '이 프로젝트는 이제 없어요. 다른 탭에서 삭제됐을 수 있어요.',
    quota: '기기 저장 공간이 부족해요. 공간을 비운 뒤 다시 시도해 주세요.',
  },
};

export const library = { en, ko };
