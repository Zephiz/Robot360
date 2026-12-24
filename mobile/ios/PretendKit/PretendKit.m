// Stands in for Insta360's kit on a simulated iPhone, where the real one cannot run. It answers the calls of
// Runner/X5/X5Kit.m with Apple's own video player, and plays an ordinary video as if it were a clip. It cannot show
// how the real kit stitches or plays. tool/check_iphone.mjs builds it. It never goes into an app for a real iPhone.
#import <AVFoundation/AVFoundation.h>
#import <UIKit/UIKit.h>

NSString *const kINSPreviewer3Force10bitVideoOutputNV12 = @"eight-bit";

/// Apple's player goes by the ending of a file, and does not know the camera's.
static AVURLAsset *Video(NSURL *file) {
  NSString *name = [file.lastPathComponent stringByAppendingString:@".mp4"];
  NSURL *copy = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:name]];
  [NSFileManager.defaultManager removeItemAtURL:copy error:nil];
  [NSFileManager.defaultManager createSymbolicLinkAtURL:copy withDestinationURL:file error:nil];
  return [AVURLAsset assetWithURL:copy];
}

@interface INSRegisterLogCallback : NSObject
@end
@implementation INSRegisterLogCallback
+ (instancetype)shareInstance {
  return [self new];
}
- (void)configLogKind:(NSInteger)kind minLogLevel:(NSInteger)level optionalFullFilePath:(NSString *)path {
  [@"The pretend kit started\n" writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
}
@end

@interface INSExtraMetadata : NSObject
@property(nonatomic, copy) NSString *cameraType, *offset, *offsetV2, *offsetV3, *offsetV6;
@property(nonatomic) int32_t videoTrackCount;
@property(nonatomic) BOOL reverseVideoTrackOrder;
@end
@implementation INSExtraMetadata
@end

@interface INSDemuxerInfo : NSObject
@property(nonatomic) NSInteger width, height;
@property(nonatomic) double videoDurationS, framerate;
@property(nonatomic) BOOL isExistAudio;
@end
@implementation INSDemuxerInfo
@end

@interface INSExtraInfo : NSObject
@property(nonatomic, strong) id gyroData;
@end
@implementation INSExtraInfo
@end

@interface INSAsset : NSObject
@property(nonatomic) INSExtraMetadata *extraMetadata;
@property(nonatomic) int64_t mediaFileSize;
@end
@implementation INSAsset
+ (INSExtraInfo *)extraInfoWithAsset:(INSAsset *)asset {
  INSExtraInfo *info = [INSExtraInfo new];
  info.gyroData = @"movement";
  return info;
}
@end

@interface INSVideoAsset : INSAsset
@property(nonatomic) NSString *path;
@property(nonatomic) INSDemuxerInfo *demuxerInfo;
@end
@implementation INSVideoAsset
- (instancetype)initWithPath:(NSString *)path cacheDir:(NSString *)folder option:(NSInteger)option {
  self = [super init];
  _path = path;
  return self;
}
- (NSError *)open {
  AVURLAsset *video = Video([NSURL fileURLWithPath:self.path]);
  AVAssetTrack *track = [video tracksWithMediaType:AVMediaTypeVideo].firstObject;
  if (!track) return [NSError errorWithDomain:@"pretend" code:-1001 userInfo:@{NSLocalizedDescriptionKey : @"no video"}];
  self.demuxerInfo = [INSDemuxerInfo new];
  self.demuxerInfo.width = track.naturalSize.width;
  self.demuxerInfo.height = track.naturalSize.height;
  self.demuxerInfo.videoDurationS = CMTimeGetSeconds(video.duration);
  self.demuxerInfo.framerate = track.nominalFrameRate;
  self.extraMetadata = [INSExtraMetadata new];
  self.extraMetadata.cameraType = @"Pretend X5";
  self.extraMetadata.offsetV3 = @"pretend";
  self.extraMetadata.videoTrackCount = 1;
  self.mediaFileSize = 1;
  return nil;
}
- (size_t)getVideoBitDepth {
  return 10;
}
@end

@interface INSGyroPBPlayer : NSObject
@property(nonatomic) NSInteger gyroPlayMode;
@end
@implementation INSGyroPBPlayer
- (instancetype)initWithPBGyroData:(id)data enableMemoryGuard:(BOOL)guard memorySafetyThreshold:(double)threshold {
  return [super init];
}
@end

@interface INSEmSegment : NSObject
@property(nonatomic) NSArray<NSURL *> *urls;
@end
@implementation INSEmSegment
- (instancetype)initWithUrl:(NSArray<NSURL *> *)urls totalSrcDurationMs:(double)duration isValid:(BOOL)valid {
  self = [super init];
  _urls = urls;
  return self;
}
@end

@interface INSFileClip : NSObject
@property(nonatomic) INSEmSegment *segment;
@end
@implementation INSFileClip
- (instancetype)initWithEmSegment:(NSArray<INSEmSegment *> *)segments
                      startTimeMs:(double)start
                        endTimeMs:(double)end
               totalSrcDurationMs:(double)duration
                       timeScales:(NSArray *)scales
                         hasAudio:(BOOL)hasAudio
                    mediaFileSize:(int64_t)bytes
                  videoTrackCount:(int32_t)tracks
           reverseVideoTrackOrder:(BOOL)reverse {
  self = [super init];
  _segment = segments.firstObject;
  return self;
}
@end

@interface INSStitchingInfo : NSObject
@end
@implementation INSStitchingInfo
@end

@interface INSRender : NSObject
@property(nonatomic) INSStitchingInfo *stitchingInfo;
@property(nonatomic) NSInteger stitchType;
@property(nonatomic) INSGyroPBPlayer *gyroPlayer;
@end
@implementation INSRender
@end

@interface INSRenderView : UIView
@property(nonatomic) INSRender *render;
@property(nonatomic) BOOL enableGyroStabilizer;
@end
@implementation INSRenderView
+ (Class)layerClass {
  return AVPlayerLayer.class;
}
- (instancetype)initWithFrame:(CGRect)frame renderType:(NSInteger)type {
  NSAssert(frame.size.width > 0 && type == 2, @"The picture needs a size and the two-lens kind");
  self = [super initWithFrame:frame];
  _render = [INSRender new];
  return self;
}
- (void)playVideoWithOffset:(NSString *)offset {
  NSAssert([offset isEqual:@"pretend"], @"The lens data of the clip has to come back");
}
- (id)getCurrentPlayImage {
  return ((AVPlayerLayer *)self.layer).isReadyForDisplay ? self : nil;
}
- (void)startDisplayLink {
}
- (void)stopDisplayLink {
}
@end

@interface INSPreviewer3Pos : NSObject
@property(nonatomic) double currentPosMs;
@end
@implementation INSPreviewer3Pos
@end

@protocol PretendPlayerDelegate
- (void)previewerPrepare:(id)player error:(NSError *)error;
- (void)previewerComplete:(id)player;
- (void)previewerSeek:(id)player serialId:(int)serialId;
- (void)previewer:(id)player error:(NSError *)error;
@end

@interface INSPreviewer3 : NSObject
@property(nonatomic, weak) id<PretendPlayerDelegate> delegate;
@property(nonatomic, weak) INSRenderView *displayDelegate;
@property(nonatomic) BOOL autoPlay;
@property(nonatomic) AVPlayer *player;
@property(nonatomic) int seeks;
@end
@implementation INSPreviewer3
- (void)setVideoSource:(NSArray<INSFileClip *> *)clips bgmSource:(id)music videoSilent:(BOOL)silent {
  self.player = [AVPlayer playerWithPlayerItem:[AVPlayerItem playerItemWithAsset:Video(clips[0].segment.urls[0])]];
  self.player.actionAtItemEnd = AVPlayerActionAtItemEndPause;
}
- (void)setOptions:(NSDictionary *)options {
  NSAssert([options isEqual:@{kINSPreviewer3Force10bitVideoOutputNV12 : @YES}], @"A 10-bit clip needs this option");
}
- (void)prepareAsync:(double)position {
  ((AVPlayerLayer *)self.displayDelegate.layer).player = self.player;
  [NSNotificationCenter.defaultCenter addObserver:self
                                         selector:@selector(ended)
                                             name:AVPlayerItemDidPlayToEndTimeNotification
                                           object:self.player.currentItem];
  [self seek:position];
  // The real kit answers on a thread of its own.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), dispatch_get_global_queue(0, 0), ^{
    [self.delegate previewerPrepare:self error:nil];
  });
}
- (void)ended {
  dispatch_async(dispatch_get_global_queue(0, 0), ^{
    [self.delegate previewerComplete:self];
  });
}
- (void)play {
  [self.player play];
}
- (void)pause {
  [self.player pause];
}
- (void)shutdown {
  [NSNotificationCenter.defaultCenter removeObserver:self];
  [self.player pause];
  self.player = nil;
}
- (int)seek:(double)position {
  self.seeks++;
  CMTime time = CMTimeMakeWithSeconds(position / 1000, 600);
  [self.player seekToTime:time
          toleranceBefore:kCMTimeZero
           toleranceAfter:kCMTimeZero
        completionHandler:^(BOOL finished) {
          self.seeks--;
        }];
  return 0;
}
- (BOOL)isSeeking {
  return self.seeks > 0;
}
- (INSPreviewer3Pos *)currentPosition {
  INSPreviewer3Pos *position = [INSPreviewer3Pos new];
  position.currentPosMs = CMTimeGetSeconds(self.player.currentTime) * 1000;
  return position;
}
- (double)getPlayingFluencyInLastNSeconds:(int)seconds {
  return 0.99;
}
@end

@protocol PretendExportDelegate
- (void)exporter2Manager:(id)manager progress:(float)progress;
- (void)exporter2Manager:(id)manager state:(NSInteger)state error:(NSError *)error;
@end

@interface INSExportSimplify : NSObject
@property(nonatomic) int width, height;
@property(nonatomic) NSInteger bitrate, stabMode;
@property(nonatomic) NSString *assetCachePath;
@property(nonatomic) BOOL bitDepth10Export;
@property(nonatomic, strong) id<PretendExportDelegate> exportManagedelegate;
@property(nonatomic) NSURL *source, *target;
@property(nonatomic) AVAssetExportSession *session;
@end
@implementation INSExportSimplify
- (instancetype)initWithURLs:(NSArray<NSURL *> *)urls outputUrl:(NSURL *)target {
  self = [super init];
  _source = urls[0];
  _target = target;
  return self;
}
- (NSError *)start {
  AVURLAsset *video = Video(self.source);
  AVAssetTrack *track = [video tracksWithMediaType:AVMediaTypeVideo][0];
  AVMutableVideoCompositionLayerInstruction *layer =
      [AVMutableVideoCompositionLayerInstruction videoCompositionLayerInstructionWithAssetTrack:track];
  [layer setTransform:CGAffineTransformMakeScale(self.width / track.naturalSize.width, self.height / track.naturalSize.height)
               atTime:kCMTimeZero];
  AVMutableVideoCompositionInstruction *whole = [AVMutableVideoCompositionInstruction videoCompositionInstruction];
  whole.timeRange = CMTimeRangeMake(kCMTimeZero, video.duration);
  whole.layerInstructions = @[ layer ];
  AVMutableVideoComposition *resized = [AVMutableVideoComposition videoComposition];
  resized.renderSize = CGSizeMake(self.width, self.height);
  resized.frameDuration = CMTimeMake(1, 10);
  resized.instructions = @[ whole ];
  self.session = [AVAssetExportSession exportSessionWithAsset:video presetName:AVAssetExportPresetHighestQuality];
  self.session.videoComposition = resized;
  self.session.outputURL = self.target;
  self.session.outputFileType = AVFileTypeMPEG4;
  [self.session exportAsynchronouslyWithCompletionHandler:^{
    BOOL done = self.session.status == AVAssetExportSessionStatusCompleted;
    [self.exportManagedelegate exporter2Manager:self state:done ? 0 : -1 error:self.session.error];
  }];
  [self tell];
  return nil;
}
- (void)tell {
  if (!self.exportManagedelegate) return;
  [self.exportManagedelegate exporter2Manager:self progress:self.session.progress];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 4), dispatch_get_global_queue(0, 0), ^{
    [self tell];
  });
}
- (void)cancel {
  [self.session cancelExport];
}
- (void)shutDown {
  self.session = nil;
}
@end
