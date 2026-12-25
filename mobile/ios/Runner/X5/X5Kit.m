#import "X5Kit.h"

#import <dlfcn.h>
#import <objc/runtime.h>

// The parts of the kit that the app uses, written down here because the kit's own files may not be published.
// startWithLog: compares them with the kit before anything is called.

@protocol KitLog
+ (id)shareInstance;
- (void)configLogKind:(NSInteger)kind minLogLevel:(NSInteger)level optionalFullFilePath:(NSString *)path;
@end

@protocol KitVideoAsset
- (id)initWithPath:(NSString *)path cacheDir:(NSString *)folder option:(NSInteger)option;
- (NSError *)open;
- (id)extraMetadata;
- (id)demuxerInfo;
- (int64_t)mediaFileSize;
- (size_t)getVideoBitDepth;
@end

@protocol KitAsset
+ (id)extraInfoWithAsset:(id)asset;
@end

@protocol KitExtraInfo
- (id)gyroData;
@end

@protocol KitMetadata
- (NSString *)cameraType;
- (NSString *)offset;
- (NSString *)offsetV2;
- (NSString *)offsetV3;
- (NSString *)offsetV6;
- (int32_t)videoTrackCount;
- (BOOL)reverseVideoTrackOrder;
@end

@protocol KitDemuxerInfo
- (NSInteger)width;
- (NSInteger)height;
- (double)videoDurationS;
- (double)framerate;
- (BOOL)isExistAudio;
@end

@protocol KitMovement
- (id)initWithPBGyroData:(id)data enableMemoryGuard:(BOOL)guard memorySafetyThreshold:(double)threshold;
- (void)setGyroPlayMode:(NSInteger)mode;
@end

@protocol KitSegment
- (id)initWithUrl:(NSArray<NSURL *> *)urls totalSrcDurationMs:(double)duration isValid:(BOOL)valid;
@end

@protocol KitFileClip
- (id)initWithEmSegment:(NSArray *)segments
             startTimeMs:(double)start
               endTimeMs:(double)end
      totalSrcDurationMs:(double)duration
              timeScales:(NSArray *)scales
                hasAudio:(BOOL)hasAudio
           mediaFileSize:(int64_t)bytes
         videoTrackCount:(int32_t)tracks
  reverseVideoTrackOrder:(BOOL)reverse;
@end

@protocol KitStitchingInfo
@end

@protocol KitRender
- (void)setStitchingInfo:(id)info;
- (void)setStitchType:(NSInteger)type;
- (void)setGyroPlayer:(id)movement;
@end

@protocol KitRenderView
- (id)initWithFrame:(CGRect)frame renderType:(NSInteger)type;
- (id)render;
- (void)setEnableGyroStabilizer:(BOOL)enable;
- (void)playVideoWithOffset:(NSString *)offset;
- (id)getCurrentPlayImage;
- (void)startDisplayLink;
- (void)stopDisplayLink;
@end

@protocol KitPlayer
- (void)setDelegate:(id)delegate;
- (void)setDisplayDelegate:(id)display;
- (void)setAutoPlay:(BOOL)autoPlay;
- (void)setVideoSource:(NSArray *)clips bgmSource:(id)music videoSilent:(BOOL)silent;
- (void)setOptions:(NSDictionary *)options;
- (void)prepareAsync:(double)position;
- (void)play;
- (void)pause;
- (void)shutdown;
- (int)seek:(double)position;
- (BOOL)isSeeking;
- (id)currentPosition;
- (double)getPlayingFluencyInLastNSeconds:(int)seconds;
@end

@protocol KitPosition
- (double)currentPosMs;
@end

@protocol KitExport
- (id)initWithURLs:(NSArray<NSURL *> *)urls outputUrl:(NSURL *)target;
- (void)setExportManagedelegate:(id)delegate;
- (void)setWidth:(int)width;
- (void)setHeight:(int)height;
- (void)setBitrate:(NSInteger)bitrate;
- (void)setStabMode:(NSInteger)mode;
- (void)setAssetCachePath:(NSString *)folder;
- (void)setBitDepth10Export:(BOOL)tenBit;
- (NSError *)start;
- (void)cancel;
- (void)shutDown;
@end

// The kit's numbers.
enum { LogToFile = 1 << 1, LogWarnings = 3 };
enum { ReadEverything = 1 | 1 << 2 | 1 << 3 | 1 << 4 | 1 << 8 | 1 << 9 | 1 << 16 | 1 << 17 };
enum { DrawTwoLensesAsSphere = 2 };
enum { NoSeamFix = 0, DynamicSeamFix = 1 };
enum { PlayStill = 2 };
enum { ExportNotSteady = -1, ExportStill = 0 };
enum { ExportComplete = 0 };

static NSDictionary<NSString *, Protocol *> *Used(void) {
  return @{
    @"INSRegisterLogCallback" : @protocol(KitLog),
    @"INSVideoAsset" : @protocol(KitVideoAsset),
    @"INSAsset" : @protocol(KitAsset),
    @"INSExtraInfo" : @protocol(KitExtraInfo),
    @"INSExtraMetadata" : @protocol(KitMetadata),
    @"INSDemuxerInfo" : @protocol(KitDemuxerInfo),
    @"INSGyroPBPlayer" : @protocol(KitMovement),
    @"INSEmSegment" : @protocol(KitSegment),
    @"INSFileClip" : @protocol(KitFileClip),
    @"INSStitchingInfo" : @protocol(KitStitchingInfo),
    @"INSRender" : @protocol(KitRender),
    @"INSRenderView" : @protocol(KitRenderView),
    @"INSPreviewer3" : @protocol(KitPlayer),
    @"INSPreviewer3Pos" : @protocol(KitPosition),
    @"INSExportSimplify" : @protocol(KitExport),
  };
}

/// The first thing that the class lacks or takes in another form.
static NSString *Lacks(NSString *name, Protocol *wanted) {
  Class class = NSClassFromString(name);
  if (!class) return name;
  NSString *lacks = nil;
  for (int ofClass = 0; ofClass < 2 && !lacks; ofClass++) {
    unsigned int count = 0;
    struct objc_method_description *methods = protocol_copyMethodDescriptionList(wanted, YES, !ofClass, &count);
    for (unsigned int i = 0; i < count && !lacks; i++) {
      Method found = ofClass ? class_getClassMethod(class, methods[i].name) : class_getInstanceMethod(class, methods[i].name);
      const char *types = found ? method_getTypeEncoding(found) : NULL;
      if (!types || strcmp(types, methods[i].types) != 0) {
        lacks = [NSString stringWithFormat:@"%@ %@", name, NSStringFromSelector(methods[i].name)];
      }
    }
    free(methods);
  }
  return lacks;
}

static NSError *Problem(NSString *message, NSError *cause) {
  NSMutableDictionary *info = [@{NSLocalizedDescriptionKey : message} mutableCopy];
  info[NSUnderlyingErrorKey] = cause;
  return [NSError errorWithDomain:@"Robot360X5" code:cause.code userInfo:info];
}

static NSString *Because(NSString *message, NSError *cause) {
  return cause ? [message stringByAppendingFormat:@" (%@ %ld: %@)", cause.domain, (long)cause.code, cause.localizedDescription]
               : message;
}

@interface X5Kit ()
+ (NSString *)cache;
@end

@interface X5Clip () {
 @package
  NSArray<NSURL *> *_files;
  NSString *_lenses;
  int64_t _mediaBytes;
  int32_t _tracks;
  BOOL _reversed, _hasSound, _tenBit;
  id _movement;
}
@end

@implementation X5Kit

static void *kit;

+ (NSString *)folder {
  return [NSBundle.mainBundle.privateFrameworksPath stringByAppendingPathComponent:@"INSCoreMedia.framework"];
}

/// The kit writes what it learns about a clip here. Lost whenever iOS needs the space.
+ (NSString *)cache {
  NSURL *caches = [NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject;
  NSURL *folder = [caches URLByAppendingPathComponent:@"X5/kit" isDirectory:YES];
  [NSFileManager.defaultManager createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:nil error:nil];
  return folder.path;
}

+ (BOOL)isInside {
  return [NSFileManager.defaultManager fileExistsAtPath:[self.folder stringByAppendingPathComponent:@"INSCoreMedia"]];
}

+ (NSString *)version {
  NSString *version = [NSBundle bundleWithPath:self.folder].infoDictionary[@"CFBundleShortVersionString"];
  return version ?: @"unknown";
}

+ (NSString *)startWithLog:(NSURL *)log {
  static NSString *problem;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    kit = dlopen([self.folder stringByAppendingPathComponent:@"INSCoreMedia"].fileSystemRepresentation, RTLD_NOW);
    if (!kit) {
      const char *reason = dlerror();
      problem = [NSString stringWithFormat:@"Insta360's kit did not load: %s", reason ?: "no reason given"];
      return;
    }
    NSDictionary<NSString *, Protocol *> *used = Used();
    for (NSString *name in [used.allKeys sortedArrayUsingSelector:@selector(compare:)]) {
      NSString *lacks = Lacks(name, used[name]);
      if (!lacks) continue;
      problem = [NSString stringWithFormat:@"This version of Insta360's kit does not fit the app: %@", lacks];
      return;
    }
  });
  if (!problem) {
    id<KitLog> logger = [(Class<KitLog>)NSClassFromString(@"INSRegisterLogCallback") shareInstance];
    [logger configLogKind:LogToFile minLogLevel:LogWarnings optionalFullFilePath:log.path];
  }
  return problem;
}

@end

@implementation X5Clip

- (instancetype)initWithFiles:(NSArray<NSURL *> *)files error:(NSError **)error {
  self = [super init];
  _files = [files copy];
  id<KitVideoAsset> asset = [NSClassFromString(@"INSVideoAsset") alloc];
  asset = [asset initWithPath:files.firstObject.path cacheDir:X5Kit.cache option:ReadEverything];
  NSError *refused = [asset open];
  id<KitMetadata> camera = asset.extraMetadata;
  id<KitDemuxerInfo> video = asset.demuxerInfo;
  // How the two lenses fit together, in the newest form that the clip has. Insta360's own example picks in this order.
  for (NSString *form in @[ camera.offsetV6 ?: @"", camera.offsetV3 ?: @"", camera.offsetV2 ?: @"", camera.offset ?: @"" ]) {
    if (!_lenses && form.length) _lenses = form;
  }
  if (refused || !video || !_lenses) {
    if (error) *error = Problem(Because(@"The kit could not read the clip’s lens data", refused), refused);
    return nil;
  }
  _durationMs = video.videoDurationS * 1000;
  _frameRate = video.framerate;
  _camera = camera.cameraType ?: @"unknown";
  // Two square pictures, in one track or in two.
  _width = 2 * MIN(video.width, video.height);
  _mediaBytes = asset.mediaFileSize;
  _tracks = camera.videoTrackCount;
  _reversed = camera.reverseVideoTrackOrder;
  _hasSound = video.isExistAudio;
  _tenBit = asset.getVideoBitDepth >= 10;
  for (NSURL *file in files) {
    NSNumber *size = nil;
    [file getResourceValue:&size forKey:NSURLFileSizeKey error:nil];
    _bytes += size.longLongValue;
  }
  return self;
}

- (BOOL)readMovement {
  id<KitVideoAsset> asset = [NSClassFromString(@"INSVideoAsset") alloc];
  asset = [asset initWithPath:_files.firstObject.path cacheDir:X5Kit.cache option:ReadEverything];
  if ([asset open]) return NO;
  id<KitExtraInfo> info = [(Class<KitAsset>)NSClassFromString(@"INSAsset") extraInfoWithAsset:asset];
  id data = info.gyroData;
  if (!data) return NO;
  id<KitMovement> movement = [NSClassFromString(@"INSGyroPBPlayer") alloc];
  movement = [movement initWithPBGyroData:data enableMemoryGuard:YES memorySafetyThreshold:0.7];
  [movement setGyroPlayMode:PlayStill];
  @synchronized(self) {
    _movement = movement;
  }
  return movement != nil;
}

- (id)takeMovement {
  @synchronized(self) {
    id movement = _movement;
    _movement = nil;
    return movement;
  }
}

@end

@implementation X5Player {
  X5Clip *_clip;
  id<KitPlayer> _player;
  UIView<KitRenderView> *_picture;
}

- (instancetype)initWithClip:(X5Clip *)clip size:(CGSize)size seamFix:(BOOL)seamFix steady:(BOOL)steady {
  self = [super init];
  _clip = clip;
  UIView<KitRenderView> *picture = [NSClassFromString(@"INSRenderView") alloc];
  _picture = [picture initWithFrame:(CGRect){CGPointZero, size} renderType:DrawTwoLensesAsSphere];
  id<KitRender> render = _picture.render;
  [render setStitchingInfo:[NSClassFromString(@"INSStitchingInfo") new]];
  [render setStitchType:seamFix ? DynamicSeamFix : NoSeamFix];
  id movement = steady ? [clip takeMovement] : nil;
  if (movement) [render setGyroPlayer:movement];
  [_picture setEnableGyroStabilizer:movement != nil];

  id<KitSegment> segment = [NSClassFromString(@"INSEmSegment") alloc];
  segment = [segment initWithUrl:clip->_files totalSrcDurationMs:clip.durationMs isValid:YES];
  id<KitFileClip> source = [NSClassFromString(@"INSFileClip") alloc];
  source = [source initWithEmSegment:@[ segment ]
                         startTimeMs:0
                           endTimeMs:clip.durationMs
                  totalSrcDurationMs:clip.durationMs
                          timeScales:nil
                            hasAudio:clip->_hasSound
                       mediaFileSize:clip->_mediaBytes
                     videoTrackCount:clip->_tracks
              reverseVideoTrackOrder:clip->_reversed];
  _player = [NSClassFromString(@"INSPreviewer3") new];
  [_player setDelegate:self];
  [_player setAutoPlay:NO];  // The screen itself carries on after a visit to another app.
  [_player setDisplayDelegate:_picture];
  [_player setVideoSource:@[ source ] bgmSource:nil videoSilent:NO];
  // Without this, the player reads the colours of a 10-bit clip wrongly.
  NSString *__unsafe_unretained *eightBit =
      (NSString *__unsafe_unretained *)dlsym(kit, "kINSPreviewer3Force10bitVideoOutputNV12");
  if (clip->_tenBit && eightBit) [_player setOptions:@{*eightBit : @YES}];
  return self;
}

- (UIView *)view { return _picture; }
- (BOOL)hasPicture { return [_picture getCurrentPlayImage] != nil; }
- (BOOL)isSeeking { return [_player isSeeking]; }
- (double)positionMs { return [(id<KitPosition>)[_player currentPosition] currentPosMs]; }
- (double)smoothness { return [_player getPlayingFluencyInLastNSeconds:3]; }

- (void)openAt:(double)positionMs playing:(BOOL)playing {
  // Shows the picture at this place, also when it does not play.
  [_player prepareAsync:positionMs];
  [_picture playVideoWithOffset:_clip->_lenses];
  if (playing) [_player play];
}

- (void)play { [_player play]; }
- (void)pause { [_player pause]; }
- (void)seekTo:(double)positionMs { [_player seek:positionMs]; }

- (void)setDrawing:(BOOL)drawing {
  if (drawing) {
    [_picture startDisplayLink];
  } else {
    [_picture stopDisplayLink];
  }
}

- (void)close {
  self.delegate = nil;
  [_picture stopDisplayLink];
  [_picture removeFromSuperview];
  [_player setDelegate:nil];
  [_player shutdown];
  [_player setDisplayDelegate:nil];
  _player = nil;
}

- (void)tell:(void (^)(id<X5PlayerDelegate> delegate))news {
  dispatch_async(dispatch_get_main_queue(), ^{
    id<X5PlayerDelegate> delegate = self.delegate;
    if (delegate) news(delegate);
  });
}

// ---- What the kit's player calls, on a thread of its own ----

- (void)previewerPrepare:(id)player error:(NSError *)error {
  if (error) return [self previewer:player error:error];
  [self tell:^(id<X5PlayerDelegate> delegate) { [delegate playerIsReady]; }];
}

- (void)previewerComplete:(id)player {
  [self tell:^(id<X5PlayerDelegate> delegate) { [delegate playerReachedTheEnd]; }];
}

- (void)previewerSeek:(id)player serialId:(int)serialId {}

- (void)previewer:(id)player error:(NSError *)error {
  NSError *problem = Problem(Because(@"The kit’s player stopped", error), error);
  [self tell:^(id<X5PlayerDelegate> delegate) { [delegate playerFailed:problem]; }];
}

@end

/// The kit prepares an export before it answers, which takes longer for a longer clip, so that is not done on the
/// main thread. All exports share this one line, because a stop does nothing before the start has answered.
static dispatch_queue_t ExportLine(void) {
  static dispatch_queue_t line;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    line = dispatch_queue_create("dev.robot360.field.export", DISPATCH_QUEUE_SERIAL);
  });
  return line;
}

@implementation X5Export {
  id<KitExport> _export;
  void (^_progress)(double);
  void (^_finished)(NSError *);
}

- (instancetype)initWithClip:(X5Clip *)clip
                      target:(NSURL *)target
                       width:(int)width
                     bitrate:(NSInteger)bitrate
                      steady:(BOOL)steady {
  self = [super init];
  _export = [NSClassFromString(@"INSExportSimplify") alloc];
  _export = [_export initWithURLs:clip->_files outputUrl:target];
  [_export setWidth:width];
  [_export setHeight:width / 2];
  [_export setBitrate:bitrate];
  // The same steadiness as the player. The kit always fixes the seam in an export.
  [_export setStabMode:steady ? ExportStill : ExportNotSteady];
  [_export setBitDepth10Export:NO];
  [_export setAssetCachePath:X5Kit.cache];
  return self;
}

- (void)startWithProgress:(void (^)(double))progress finished:(void (^)(NSError *))finished {
  _progress = progress;
  _finished = finished;
  id<KitExport> export = _export;
  [export setExportManagedelegate:self];
  dispatch_async(ExportLine(), ^{
    NSError *refused = [export start];
    if (!refused) return;
    NSError *problem = Problem(Because(@"The kit did not start", refused), refused);
    dispatch_async(dispatch_get_main_queue(), ^{
      if (self->_export) [self end:problem];
    });
  });
}

- (void)stop {
  _finished = nil;
  id<KitExport> export = _export;
  dispatch_async(ExportLine(), ^{
    [export cancel];
  });
  [self end:nil];
}

/// The kit asks to be shut down after every export. It holds on to this object until then.
- (void)end:(NSError *)error {
  id<KitExport> export = _export;
  void (^finished)(NSError *) = _finished;
  _export = nil;
  _progress = nil;
  _finished = nil;
  dispatch_async(ExportLine(), ^{
    [export setExportManagedelegate:nil];
    [export shutDown];
    if (!finished) return;
    dispatch_async(dispatch_get_main_queue(), ^{
      finished(error);
    });
  });
}

// ---- What the kit's export calls, on a thread of its own ----

- (void)exporter2Manager:(id)manager progress:(float)progress {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self->_progress) self->_progress(progress);
  });
}

- (void)exporter2Manager:(id)manager state:(NSInteger)state error:(NSError *)error {
  NSString *message = [NSString stringWithFormat:@"The kit stopped in state %ld", (long)state];
  NSError *problem = state == ExportComplete ? nil : Problem(Because(message, error), error);
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self->_export) [self end:problem];
  });
}

- (void)exporter2Manager:(id)manager
           correctOffset:(NSString *)offset
                errorNum:(int)errors
                totalNum:(int)total
               clipIndex:(int)clip
                    type:(NSString *)type {
}

@end
