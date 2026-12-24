#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

/// One X5 clip on the phone, with what Insta360's kit read from it.
NS_SWIFT_SENDABLE @interface X5Clip : NSObject
@property(nonatomic, readonly) double durationMs;
@property(nonatomic, readonly) int64_t bytes;
@property(nonatomic, readonly) double frameRate;
@property(nonatomic, readonly) NSString *camera;
/// How wide the finished 360 picture is. The clip itself holds the pictures of two lenses.
@property(nonatomic, readonly) NSInteger width;
- (instancetype)init NS_UNAVAILABLE;
/// Slow for a long clip, so not on the main thread. More than one file only when the camera split one recording.
- (nullable instancetype)initWithFiles:(NSArray<NSURL *> *)files error:(NSError **)error;
/// Reads the camera's movement, which the steady picture needs. Slow for a long clip, so not on the main thread.
/// Gives NO when the clip has none, or when the phone has too little memory for it.
- (BOOL)readMovement;
@end

/// Insta360's kit for iPhone (INSCoreMedia). It is licensed, so it is not in this repository. tool/add_x5_kit.sh puts
/// it into a finished app in private. Nothing here needs it to build: the kit is only looked up while the app runs.
@interface X5Kit : NSObject
@property(class, nonatomic, readonly) BOOL isInside;
@property(class, nonatomic, readonly) NSString *version;
/// Loads the kit, and checks that it has everything used here. Gives what is wrong, or nil when it is ready.
+ (nullable NSString *)startWithLog:(NSURL *)log NS_SWIFT_NAME(start(log:));
@end

/// What the player tells.
NS_SWIFT_UI_ACTOR @protocol X5PlayerDelegate <NSObject>
- (void)playerIsReady;
- (void)playerReachedTheEnd;
- (void)playerFailed:(NSError *)error;
@end

/// Plays a clip as a 360 picture that you turn with a finger and zoom by pinching.
NS_SWIFT_UI_ACTOR @interface X5Player : NSObject
@property(nonatomic, weak, nullable) id<X5PlayerDelegate> delegate;
@property(nonatomic, readonly) UIView *view;
/// YES once there is a picture on the screen.
@property(nonatomic, readonly) BOOL hasPicture;
@property(nonatomic, readonly) BOOL isSeeking;
@property(nonatomic, readonly) double positionMs;
/// The kit's own measure of how smoothly the last seconds played. 1 is best, below 0 means not measured.
@property(nonatomic, readonly) double smoothness;
- (instancetype)init NS_UNAVAILABLE;
- (instancetype)initWithClip:(X5Clip *)clip size:(CGSize)size seamFix:(BOOL)seamFix steady:(BOOL)steady;
- (void)openAt:(double)positionMs playing:(BOOL)playing NS_SWIFT_NAME(open(at:playing:));
- (void)play;
- (void)pause;
- (void)seekTo:(double)positionMs NS_SWIFT_NAME(seek(to:));
/// An app that is not on the screen may not draw.
- (void)setDrawing:(BOOL)drawing;
- (void)close;
@end

/// Stitches a clip into an ordinary 360 video.
NS_SWIFT_UI_ACTOR @interface X5Export : NSObject
- (instancetype)init NS_UNAVAILABLE;
- (instancetype)initWithClip:(X5Clip *)clip
                      target:(NSURL *)target
                       width:(int)width
                     bitrate:(NSInteger)bitrate
                      steady:(BOOL)steady;
/// The second block runs once, with an error if there is no finished video.
- (void)startWithProgress:(void (^)(double share))progress finished:(void (^)(NSError *_Nullable error))finished
    NS_SWIFT_NAME(start(progress:finished:));
- (void)stop;
@end

NS_ASSUME_NONNULL_END
